import "../src/lib/zod-config";
import { authSchema, type AuthCredentials } from "../src/lib/requests/auth-schema";
import type { D1Database } from "./d1";
import {
  apiResponse,
  DEFAULT_SITE_ORIGIN,
  TURNSTILE_TEST_SECRETS,
  isJson,
  originAllowed,
  readCapped,
  verifyTurnstile,
  type RateLimiter,
} from "./http";

export interface AuthEnv {
  DB: D1Database;
  AUTH_LIMIT_PER_IP: RateLimiter;
  AUTH_LIMIT_GLOBAL: RateLimiter;
  SITE_ORIGIN?: string;
  LOCAL_DEV?: string;
  TURNSTILE_SECRET?: string;
}

export const SESSION_COOKIE = "gtnh_session";
// Cloudflare Workers rejects PBKDF2 iteration counts above 100000.
export const PBKDF2_ITERATIONS = 100_000;

const SESSION_DAYS = 30;
const MAX_AUTH_BODY_BYTES = 4 * 1024;
const encoder = new TextEncoder();

export type AuthErrorCode =
  | "not-found"
  | "method-not-allowed"
  | "bad-origin"
  | "unsupported-media-type"
  | "too-large"
  | "bad-json"
  | "invalid"
  | "rate-limited"
  | "unavailable"
  | "bot-check-failed"
  | "bot-check-unavailable"
  | "unauthorized"
  | "invalid-credentials"
  | "username-taken"
  | "forbidden"
  | "conflict";

const STATUS: Record<AuthErrorCode, number> = {
  "not-found": 404,
  "method-not-allowed": 405,
  "bad-origin": 403,
  "unsupported-media-type": 415,
  "too-large": 413,
  "bad-json": 400,
  invalid: 400,
  "rate-limited": 429,
  unavailable: 503,
  "bot-check-failed": 403,
  "bot-check-unavailable": 502,
  unauthorized: 401,
  "invalid-credentials": 401,
  "username-taken": 409,
  forbidden: 403,
  conflict: 409,
};

export function fail(error: AuthErrorCode, extra?: Record<string, string>): Response {
  return apiResponse({ ok: false, error }, STATUS[error], extra);
}

export function methodNotAllowed(allow: string): Response {
  return fail("method-not-allowed", { Allow: allow });
}

function databaseError(error?: unknown): Response {
  console.error("auth: database operation failed", error instanceof Error ? error.message : String(error ?? ""));
  return fail("unavailable");
}

export function isAuthPath(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}

export interface OriginEnv {
  SITE_ORIGIN?: string;
  LOCAL_DEV?: string;
}

export type OriginResult = { origin: string } | Response;

export function checkOrigin(request: Request, env: OriginEnv): OriginResult {
  const origin = request.headers.get("Origin");
  if (!origin) {
    return request.method === "GET" ? { origin: "" } : fail("bad-origin");
  }
  const allowed = originAllowed(
    origin,
    env.SITE_ORIGIN?.trim() || DEFAULT_SITE_ORIGIN,
    env.LOCAL_DEV === "true",
  );
  return allowed ? { origin } : fail("bad-origin");
}

async function perIpAllowed(request: Request, env: AuthEnv): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  return (await env.AUTH_LIMIT_PER_IP.limit({ key: ip || "no-address" })).success;
}

async function parseCredentials(request: Request): Promise<{ data: AuthCredentials } | Response> {
  if (!isJson(request.headers.get("Content-Type"))) {
    return fail("unsupported-media-type");
  }
  const bytes = await readCapped(request, MAX_AUTH_BODY_BYTES);
  if (bytes === "too-large") {
    return fail("too-large");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail("bad-json");
  }
  const parsed = authSchema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail("invalid");
}

async function checkBot(
  request: Request,
  env: AuthEnv,
  fetchImpl: typeof fetch,
  origin: string,
  token: string,
  action: "register" | "login",
): Promise<Response | null> {
  if (!env.TURNSTILE_SECRET) {
    return fail("unavailable");
  }
  if (!(await perIpAllowed(request, env))) {
    return fail("rate-limited");
  }
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  const verdict = await verifyTurnstile(
    {
      secret: env.TURNSTILE_SECRET,
      token,
      ip,
      hostname: new URL(origin).hostname,
      action,
      acceptTestAnswers:
        env.LOCAL_DEV === "true" && TURNSTILE_TEST_SECRETS.has(env.TURNSTILE_SECRET),
    },
    fetchImpl,
  );
  if (verdict !== "passed") {
    return fail(verdict === "failed" ? "bot-check-failed" : "bot-check-unavailable");
  }
  if (!(await env.AUTH_LIMIT_GLOBAL.limit({ key: "site" })).success) {
    return fail("rate-limited");
  }
  return null;
}

async function checkSimpleAccess(request: Request, env: AuthEnv): Promise<Response | null> {
  const origin = checkOrigin(request, env);
  if (origin instanceof Response) {
    return origin;
  }
  return (await perIpAllowed(request, env)) ? null : fail("rate-limited");
}

export async function handleAuth(
  request: Request,
  env: AuthEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/auth/register" || pathname === "/api/auth/login") {
    if (request.method !== "POST") {
      return methodNotAllowed("POST");
    }
    const action = pathname === "/api/auth/register" ? "register" : "login";
    const origin = checkOrigin(request, env);
    if (origin instanceof Response) {
      return origin;
    }
    const parsed = await parseCredentials(request);
    if (parsed instanceof Response) {
      return parsed;
    }
    const botFailure = await checkBot(
      request,
      env,
      fetchImpl,
      origin.origin,
      parsed.data.turnstileToken,
      action,
    );
    if (botFailure) {
      return botFailure;
    }
    return action === "register" ? register(parsed.data, env) : login(parsed.data, env);
  }
  if (pathname === "/api/auth/logout") {
    if (request.method !== "POST") {
      return methodNotAllowed("POST");
    }
    const accessFailure = await checkSimpleAccess(request, env);
    return accessFailure ?? logout(request, env);
  }
  if (pathname === "/api/auth/me") {
    if (request.method !== "GET") {
      return methodNotAllowed("GET");
    }
    const accessFailure = await checkSimpleAccess(request, env);
    return accessFailure ?? me(request, env);
  }
  return fail("not-found");
}

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
}

export interface SessionUserRow {
  id: string;
  username: string;
}

async function register(credentials: AuthCredentials, env: AuthEnv): Promise<Response> {
  const userId = crypto.randomUUID();
  const session = await makeSession(userId);
  try {
    const passwordHash = await hashPassword(credentials.password);
    await env.DB.prepare(
      "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(userId, credentials.username, passwordHash, Date.now())
      .run();
    try {
      await env.DB.prepare(
        "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
      )
        .bind(session.hash, userId, session.expiresAt, session.createdAt)
        .run();
    } catch (error) {
      await env.DB.prepare("DELETE FROM users WHERE id = ?")
        .bind(userId)
        .run()
        .catch(() => undefined);
      throw error;
    }
  } catch (error) {
    return isUniqueConstraint(error) ? fail("username-taken") : databaseError(error);
  }
  return apiResponse({ ok: true, user: { id: userId, username: credentials.username } }, 200, {
    "Set-Cookie": sessionCookie(session.token, env),
  });
}

async function login(credentials: AuthCredentials, env: AuthEnv): Promise<Response> {
  let user: UserRow | null;
  try {
    user = await env.DB.prepare("SELECT id, username, password_hash FROM users WHERE username = ?")
      .bind(credentials.username)
      .first<UserRow>();
  } catch {
    return databaseError();
  }
  if (!user) {
    return fail("invalid-credentials");
  }
  let valid = false;
  try {
    valid = await verifyPassword(credentials.password, user.password_hash);
  } catch {
    return databaseError();
  }
  if (!valid) {
    return fail("invalid-credentials");
  }
  const session = await makeSession(user.id);
  try {
    await env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(session.hash, user.id, session.expiresAt, session.createdAt)
      .run();
  } catch {
    return databaseError();
  }
  return apiResponse({ ok: true, user: { id: user.id, username: user.username } }, 200, {
    "Set-Cookie": sessionCookie(session.token, env),
  });
}

async function logout(request: Request, env: AuthEnv): Promise<Response> {
  const token = readSessionCookie(request);
  if (token) {
    try {
      await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
        .bind(await hashToken(token))
        .run();
    } catch {
      return databaseError();
    }
  }
  return apiResponse({ ok: true }, 200, { "Set-Cookie": sessionCookie("", env, 0) });
}

async function me(request: Request, env: AuthEnv): Promise<Response> {
  const token = readSessionCookie(request);
  if (!token) {
    return fail("unauthorized");
  }
  let user: SessionUserRow | null;
  try {
    user = await env.DB.prepare(
      "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
    )
      .bind(await hashToken(token), Date.now())
      .first<SessionUserRow>();
  } catch {
    return databaseError();
  }
  if (!user) {
    return fail("unauthorized");
  }
  return apiResponse({ ok: true, user: { id: user.id, username: user.username } });
}

function readSessionCookie(request: Request): string | undefined {
  const header = request.headers.get("Cookie");
  if (!header) {
    return undefined;
  }
  for (const part of header.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      return value.join("=");
    }
  }
  return undefined;
}

/** Resolve the raw cookie to a user without exposing the token or password hash. */
export async function getSessionUser(
  request: Request,
  env: { DB: D1Database },
): Promise<SessionUserRow | null> {
  const token = readSessionCookie(request);
  if (!token) {
    return null;
  }
  return env.DB.prepare(
    "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  )
    .bind(await hashToken(token), Date.now())
    .first<SessionUserRow>();
}

async function makeSession(userId: string) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  return {
    token,
    hash: await hashToken(token),
    userId,
    expiresAt: now + SESSION_DAYS * 24 * 60 * 60 * 1000,
    createdAt: now,
  };
}

function sessionCookie(token: string, env: AuthEnv, maxAge = SESSION_DAYS * 24 * 60 * 60): string {
  const secure = env.LOCAL_DEV === "true" ? "" : "; Secure";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly${secure}; SameSite=Lax; Max-Age=${maxAge}`;
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  return toHex(new Uint8Array(digest));
}

export async function hashPassword(
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt, iterations);
  return `pbkdf2-sha256$${iterations}$${toHex(salt)}$${toHex(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iterationsText, saltHex, hashHex, ...rest] = stored.split("$");
  const iterations = Number(iterationsText);
  const salt = fromHex(saltHex ?? "");
  const expected = fromHex(hashHex ?? "");
  if (
    scheme !== "pbkdf2-sha256" ||
    rest.length > 0 ||
    !salt ||
    !expected ||
    expected.length !== 32 ||
    !Number.isSafeInteger(iterations) ||
    iterations < 1 ||
    iterations > PBKDF2_ITERATIONS
  ) {
    return false;
  }
  const actual = await derivePassword(password, salt, iterations);
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= actual[index]! ^ expected[index]!;
  }
  return difference === 0;
}

async function derivePassword(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt.slice().buffer as ArrayBuffer, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array | undefined {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) {
    return undefined;
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function isUniqueConstraint(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(message);
}
