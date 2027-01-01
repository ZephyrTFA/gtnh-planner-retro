export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export const DEFAULT_SITE_ORIGIN = "https://gtnhplanretro.tfaluc.com";
export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const TURNSTILE_TEST_SECRETS = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
]);

export const API_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};

export function apiResponse(body: unknown, status = 200, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extra } });
}

/** The site itself, or (local runs only) a page on localhost. */
export function originAllowed(origin: string, siteOrigin: string, localDev: boolean): boolean {
  if (origin === siteOrigin.replace(/\/+$/, "")) {
    return true;
  }
  return localDev && /^http:\/\/localhost(?::\d{1,5})?$/.test(origin);
}

/** `application/json`, with at most a UTF-8 charset. */
export function isJson(contentType: string | null): boolean {
  if (!contentType) {
    return false;
  }
  const [type, ...params] = contentType.split(";").map((part) => part.trim().toLowerCase());
  return (
    type === "application/json" && params.every((part) => part === "" || part === "charset=utf-8")
  );
}

/** Read a body without trusting Content-Length or allowing an unbounded stream. */
export async function readCapped(request: Request, max: number): Promise<Uint8Array | "too-large"> {
  const declared = request.headers.get("Content-Length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > max) {
    return "too-large";
  }
  if (!request.body) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return "too-large";
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** Verify a Turnstile token for one specific form action. */
export async function verifyTurnstile(
  check: {
    secret: string;
    token: string;
    ip: string;
    hostname: string;
    action: string;
    acceptTestAnswers: boolean;
  },
  fetchImpl: typeof fetch,
): Promise<"passed" | "failed" | "unavailable"> {
  let outcome: { success?: unknown; hostname?: unknown; action?: unknown };
  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        secret: check.secret,
        response: check.token,
        ...(check.ip ? { remoteip: check.ip } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.error(`worker: siteverify answered ${response.status}`);
      return "unavailable";
    }
    outcome = (await response.json()) as typeof outcome;
  } catch {
    console.error("worker: siteverify could not be reached");
    return "unavailable";
  }
  if (outcome.success !== true) {
    return "failed";
  }
  if (check.acceptTestAnswers) {
    return "passed";
  }
  return outcome.hostname === check.hostname && outcome.action === check.action
    ? "passed"
    : "failed";
}
