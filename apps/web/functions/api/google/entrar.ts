/**
 * Córtex: GET /api/google/entrar — connect her Google Drive (once, for every device).
 * Sends the browser to Google's consent screen; Google comes back to /api/google/retorno.
 */
import { GOOGLE_SCOPE, googleConfigured, redirectUri, STATE_COOKIE, type SyncContext } from "../../../functions-lib/cortex-sync";

export const onRequestGet = ({ request, env }: SyncContext): Response => {
  if (!googleConfigured(env)) {
    return new Response("O Google Drive ainda não foi configurado no Córtex (faltam GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET).", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const state = crypto.randomUUID();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!.trim());
  url.searchParams.set("redirect_uri", redirectUri(request));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPE);
  // offline + consent: Google returns a refresh token, so no device ever has to sign in again.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.toString(),
      "Cache-Control": "no-store",
      "Set-Cookie": `${STATE_COOKIE}=${state}; Path=/api/google; Max-Age=600; HttpOnly; Secure; SameSite=Lax`,
    },
  });
};
