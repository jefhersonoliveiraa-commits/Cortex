/**
 * Córtex: shared guard for the free AI endpoints (/api/transcribe and /api/ai/*).
 *
 * The free Cloudflare/Gemini quota belongs to whoever deploys the site, so these
 * endpoints only answer:
 *   1. requests coming from the site itself (same origin), and
 *   2. when the CORTEX_ACCESS_CODE secret is set, requests that carry that code
 *      (cookie `cortex_code`, set once by /api/acesso?codigo=..., header `x-cortex-code`
 *      or `Authorization: Bearer <code>`).
 *
 * Lives outside functions/ so Cloudflare Pages does not turn it into a route.
 */

export interface CortexEnv {
  /** Optional shared secret. When set, every AI request must carry it. */
  CORTEX_ACCESS_CODE?: string;
}

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin");
  const self = new URL(request.url).origin;
  return {
    "Access-Control-Allow-Origin": origin === self ? origin : self,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, x-cortex-code, x-cortex-provider",
    Vary: "Origin",
  };
}

export function jsonResponse(
  body: unknown,
  status: number,
  request: Request,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(request) },
  });
}

/** Constant-time string comparison so the code cannot be guessed byte by byte. */
export function safeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

export const ACCESS_COOKIE = "cortex_code";

export function presentedCode(request: Request): string {
  const cookie = (request.headers.get("Cookie") ?? "")
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([name]) => name === ACCESS_COOKIE);
  if (cookie?.[1]) return decodeURIComponent(cookie.slice(1).join("=")).trim();
  const header = request.headers.get("x-cortex-code");
  if (header) return header.trim();
  const auth = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match ? match[1].trim() : "";
}

/** Returns an error Response when the request may not use the AI quota, otherwise null. */
export function checkAccess(request: Request, env: CortexEnv): Response | null {
  const origin = request.headers.get("Origin");
  const self = new URL(request.url).origin;
  // Browsers always send Origin on cross-origin POSTs; a foreign one is refused outright.
  if (origin && origin !== self) {
    return jsonResponse({ error: "origin_not_allowed" }, 403, request);
  }
  const expected = env.CORTEX_ACCESS_CODE?.trim();
  if (expected && !safeEqual(presentedCode(request), expected)) {
    return jsonResponse(
      { error: "access_code_required", message: "Código de acesso inválido ou ausente." },
      401,
      request,
    );
  }
  return null;
}
