/**
 * Córtex: GET /api/acesso?codigo=XXXX — unlocks the free AI on this browser.
 *
 * When the CORTEX_ACCESS_CODE secret is set, open this link once on her phone. It stores the
 * code in a secure, HttpOnly cookie (1 year) and goes back to the editor. Without the secret
 * the AI is open to anyone using the site, and this page just redirects.
 */
import { ACCESS_COOKIE, safeEqual, type CortexEnv } from "../../functions-lib/cortex-access";

interface Context {
  request: Request;
  env: CortexEnv;
}

const page = (title: string, text: string, status: number) =>
  new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.25rem"><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p><p><a href="/">Voltar ao Córtex</a></p></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

export const onRequestGet = ({ request, env }: Context): Response => {
  const expected = env.CORTEX_ACCESS_CODE?.trim();
  if (!expected) return Response.redirect(new URL("/", request.url).toString(), 302);
  const code = new URL(request.url).searchParams.get("codigo")?.trim() ?? "";
  if (!code || !safeEqual(code, expected)) {
    return page("Código inválido", "Confira o link que você recebeu e abra de novo.", 401);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/",
      "Cache-Control": "no-store",
      "Set-Cookie": `${ACCESS_COOKIE}=${encodeURIComponent(code)}; Path=/api; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`,
    },
  });
};
