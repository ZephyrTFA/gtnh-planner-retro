import { describe, expect, it, vi } from "vitest";
import { handleAuth, hashPassword, verifyPassword, type AuthEnv } from "./auth";
import type { D1Database, D1Statement } from "./d1";
import { DEFAULT_SITE_ORIGIN, SITEVERIFY_URL } from "./http";

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  created_at: number;
}

interface SessionRow {
  token_hash: string;
  user_id: string;
  expires_at: number;
  created_at: number;
}

class FakeD1 implements D1Database {
  users = new Map<string, UserRow>();
  sessions = new Map<string, SessionRow>();
  failSessionInsert = false;

  prepare(query: string): D1Statement {
    let values: unknown[] = [];
    const execute = (mode: "first" | "run"): unknown => {
      if (query.startsWith("INSERT INTO users")) {
        const [id, username, passwordHash, createdAt] = values as [string, string, string, number];
        if ([...this.users.values()].some((user) => user.username === username)) {
          throw new Error("UNIQUE constraint failed: users.username");
        }
        this.users.set(id, { id, username, password_hash: passwordHash, created_at: createdAt });
        return undefined;
      }
      if (query.startsWith("INSERT INTO sessions")) {
        if (this.failSessionInsert) throw new Error("FOREIGN KEY constraint failed");
        const [tokenHash, userId, expiresAt, createdAt] = values as [
          string,
          string,
          number,
          number,
        ];
        this.sessions.set(tokenHash, {
          token_hash: tokenHash,
          user_id: userId,
          expires_at: expiresAt,
          created_at: createdAt,
        });
        return undefined;
      }
      if (query.includes("FROM users WHERE username")) {
        return [...this.users.values()].find((user) => user.username === values[0]) ?? null;
      }
      if (query.startsWith("DELETE FROM sessions")) {
        this.sessions.delete(values[0] as string);
        return undefined;
      }
      if (query.startsWith("DELETE FROM users")) {
        const id = values[0] as string;
        this.users.delete(id);
        for (const [hash, session] of this.sessions) {
          if (session.user_id === id) this.sessions.delete(hash);
        }
        return undefined;
      }
      if (query.includes("JOIN users")) {
        const session = this.sessions.get(values[0] as string);
        const user = session ? this.users.get(session.user_id) : undefined;
        return session && user && session.expires_at > Number(values[1])
          ? { id: user.id, username: user.username }
          : null;
      }
      throw new Error(`Unexpected query: ${query}`);
    };
    const statement: D1Statement = {
      bind(...bindValues) {
        values = bindValues;
        return statement;
      },
      async first<T>() {
        return (await execute("first")) as T | null;
      },
      async all<T>() {
        return { results: [] as T[] };
      },
      async run() {
        return execute("run");
      },
    };
    return statement;
  }

  async batch(statements: D1Statement[]): Promise<unknown[]> {
    const users = new Map(this.users);
    const sessions = new Map(this.sessions);
    try {
      for (const statement of statements) {
        await statement.run();
      }
      return [];
    } catch (error) {
      this.users = users;
      this.sessions = sessions;
      throw error;
    }
  }
}

function limiter() {
  return { limit: vi.fn(async () => ({ success: true })) };
}

function makeEnv(overrides: Partial<AuthEnv> = {}) {
  const db = new FakeD1();
  const perIp = limiter();
  const global = limiter();
  const env: AuthEnv = {
    DB: db,
    AUTH_LIMIT_PER_IP: perIp,
    AUTH_LIMIT_GLOBAL: global,
    SITE_ORIGIN: DEFAULT_SITE_ORIGIN,
    TURNSTILE_SECRET: "turnstile-secret",
    ...overrides,
  };
  return { env, db, perIp, global };
}

function network(action: "register" | "login", success = true) {
  return vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === SITEVERIFY_URL) {
      return Response.json({ success, hostname: "gtnhplanretro.tfaluc.com", action });
    }
    throw new Error(`Unexpected fetch: ${String(input)}`);
  }) as unknown as typeof fetch;
}

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://gtnhplanretro.tfaluc.com${path}`, {
    method: "POST",
    headers: {
      Origin: DEFAULT_SITE_ORIGIN,
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.9",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

function getMe(cookie?: string) {
  return new Request("https://gtnhplanretro.tfaluc.com/api/auth/me", {
    headers: cookie ? { Cookie: cookie } : undefined,
  });
}

function cookieFrom(response: Response): string {
  return response.headers.get("Set-Cookie")!.split(";")[0]!;
}

const credentials = { username: "alice", password: "password123", turnstileToken: "token" };

describe("password hashing", () => {
  it("uses a work factor supported by Cloudflare Workers", async () => {
    const stored = await hashPassword(credentials.password);
    expect(stored).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(await verifyPassword(credentials.password, stored)).toBe(true);
  });

  it("verifies the right password and rejects the wrong one", async () => {
    const stored = await hashPassword(credentials.password, 1_000);
    expect(stored).toMatch(/^pbkdf2-sha256\$1000\$/);
    expect(await verifyPassword(credentials.password, stored)).toBe(true);
    expect(await verifyPassword("wrong password", stored)).toBe(false);
    expect(await verifyPassword(credentials.password, "not-a-hash")).toBe(false);
  });
});

describe("authentication endpoints", () => {
  it("registers, reads the session, and logs out", async () => {
    const { env, db, perIp, global } = makeEnv();
    const registered = await handleAuth(
      post("/api/auth/register", credentials),
      env,
      network("register"),
    );
    expect(registered.status).toBe(200);
    expect((await registered.json()).user.username).toBe("alice");
    expect(registered.headers.get("Set-Cookie")).toContain("HttpOnly");
    expect(registered.headers.get("Set-Cookie")).toContain("Secure");
    expect(db.users.size).toBe(1);
    expect(db.sessions.size).toBe(1);
    expect(perIp.limit).toHaveBeenCalledTimes(1);
    expect(global.limit).toHaveBeenCalledTimes(1);
    expect([...db.users.values()][0]!.password_hash).not.toBe(credentials.password);

    const cookie = cookieFrom(registered);
    const me = await handleAuth(getMe(cookie), env);
    expect(me.status).toBe(200);
    expect((await me.json()).user.username).toBe("alice");

    const loggedOut = await handleAuth(post("/api/auth/logout", {}, { Cookie: cookie }), env);
    expect(loggedOut.status).toBe(200);
    expect(db.sessions.size).toBe(0);
    expect((await handleAuth(getMe(cookie), env)).status).toBe(401);
  });

  it("rolls back the user when the session insert fails", async () => {
    const { env, db } = makeEnv();
    db.failSessionInsert = true;
    const response = await handleAuth(
      post("/api/auth/register", credentials),
      env,
      network("register"),
    );
    expect(response.status).toBe(503);
    expect(db.users.size).toBe(0);
    expect(db.sessions.size).toBe(0);
  });

  it("logs in with the stored password hash", async () => {
    const { env, db } = makeEnv();
    await handleAuth(post("/api/auth/register", credentials), env, network("register"));
    const login = await handleAuth(post("/api/auth/login", credentials), env, network("login"));
    expect(login.status).toBe(200);
    expect(db.sessions.size).toBe(2);
    expect((await handleAuth(getMe(cookieFrom(login)), env)).status).toBe(200);

    const wrong = await handleAuth(
      post("/api/auth/login", { ...credentials, password: "wrong password" }),
      env,
      network("login"),
    );
    expect(wrong.status).toBe(401);
  });

  it("rejects a duplicate username without leaving a partial session", async () => {
    const { env, db } = makeEnv();
    await handleAuth(post("/api/auth/register", credentials), env, network("register"));
    const duplicate = await handleAuth(
      post("/api/auth/register", credentials),
      env,
      network("register"),
    );
    expect(duplicate.status).toBe(409);
    expect(db.users.size).toBe(1);
    expect(db.sessions.size).toBe(1);
  });

  it("checks origin, schema, methods, and Turnstile before writing", async () => {
    const { env, db } = makeEnv();
    const foreign = post("/api/auth/register", credentials, { Origin: "https://evil.example" });
    expect((await handleAuth(foreign, env, network("register"))).status).toBe(403);
    expect(
      (
        await handleAuth(
          post("/api/auth/register", { ...credentials, username: "x" }),
          env,
          network("register"),
        )
      ).status,
    ).toBe(400);
    expect(
      (await handleAuth(post("/api/auth/register", credentials), env, network("register", false)))
        .status,
    ).toBe(403);
    expect(db.users.size).toBe(0);

    const wrongMethod = new Request("https://gtnhplanretro.tfaluc.com/api/auth/me", {
      method: "POST",
    });
    expect((await handleAuth(wrongMethod, env)).status).toBe(405);
    expect((await handleAuth(post("/api/auth/unknown", {}), env)).status).toBe(404);
  });
});
