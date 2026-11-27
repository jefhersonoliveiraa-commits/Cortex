/**
 * Córtex: login for the whole site (pages, assets and the AI endpoints).
 *
 * Active only when the CORTEX_LOGIN_USER and CORTEX_LOGIN_PASSWORD secrets exist in
 * Cloudflare. There is a single shared account and no way to create another one.
 *   GET  /entrar  login page
 *   POST /entrar  checks the user and password, sets the session cookie
 *   GET  /sair    signs out on this device
 */
import {
  clearedSessionCookie,
  createSession,
  credentialsMatch,
  loginEnabled,
  loginPage,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  verifySession,
  type LoginEnv,
} from "../functions-lib/cortex-login";

interface Context {
  request: Request;
  env: LoginEnv;
  next: () => Promise<Response>;
}

/** Files the login page itself needs, served without a session. */
const PUBLIC = /^\/(?:favicon\.svg|icons\/[\w.-]+|manifest\.json|robots\.txt)$/;

const html = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "same-origin",
      ...extra,
    },
  });

/** Only same-site paths, never "//evil.com" or "/entrar" loops. */
export function safeNext(value: unknown): string {
  const next = typeof value === "string" ? value : "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || next.startsWith("/entrar")) return "/";
  return next.slice(0, 500);
}

export const onRequest = async ({ request, env, next }: Context): Promise<Response> => {
  if (!loginEnabled(env)) return next();
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/entrar") {
    if (request.method === "POST") {
      const form = await request.formData().catch(() => null);
      const user = String(form?.get("usuario") ?? "");
      const password = String(form?.get("senha") ?? "");
      const target = safeNext(form?.get("next"));
      if (await credentialsMatch(env, user, password)) {
        return new Response(null, {
          status: 303,
          headers: { Location: target, "Set-Cookie": sessionCookie(await createSession(env)), "Cache-Control": "no-store" },
        });
      }
      // Slow down guessing a little; waiting costs no CPU.
      await new Promise((resolve) => setTimeout(resolve, 800));
      return html(loginPage({ error: "Usuário ou senha incorretos.", user, next: target }), 401);
    }
    if (await verifySession(env, readCookie(request, SESSION_COOKIE))) {
      return Response.redirect(new URL(safeNext(url.searchParams.get("next")), url).toString(), 302);
    }
    return html(loginPage({ next: safeNext(url.searchParams.get("next")) }));
  }

  if (path === "/sair") {
    return new Response(null, { status: 302, headers: { Location: "/entrar", "Set-Cookie": clearedSessionCookie, "Cache-Control": "no-store" } });
  }

  if (PUBLIC.test(path)) return next();
  if (await verifySession(env, readCookie(request, SESSION_COOKIE))) return next();

  if (path.startsWith("/api/")) {
    return new Response(JSON.stringify({ error: "login_required", message: "Entre no Córtex de novo." }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  const wantsPage = request.method === "GET" && (request.headers.get("Accept") ?? "").includes("text/html");
  if (wantsPage) {
    const target = safeNext(path + url.search);
    return Response.redirect(new URL(`/entrar${target === "/" ? "" : `?next=${encodeURIComponent(target)}`}`, url).toString(), 302);
  }
  return new Response("Login necessário", { status: 401, headers: { "Cache-Control": "no-store" } });
};
