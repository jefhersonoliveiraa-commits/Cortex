/** Córtex: GET /api/google/retorno — Google sends her back here after she allows Drive access. */
import { readCookie } from "../../../functions-lib/cortex-login";
import {
  emailFromIdToken,
  ensureFolder,
  googleConfigured,
  googleToken,
  ready,
  redirectUri,
  STATE_COOKIE,
  type SyncContext,
} from "../../../functions-lib/cortex-sync";

const back = (request: Request, result: string) =>
  new Response(null, {
    status: 302,
    headers: {
      Location: new URL(`/?google=${result}`, request.url).toString(),
      "Cache-Control": "no-store",
      "Set-Cookie": `${STATE_COOKIE}=; Path=/api/google; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
    },
  });

export const onRequestGet = async ({ request, env }: SyncContext): Promise<Response> => {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  if (!googleConfigured(env)) return back(request, "nao-configurado");
  if (url.searchParams.get("error")) return back(request, "cancelado");
  if (!code || !state || state !== readCookie(request, STATE_COOKIE)) return back(request, "erro");

  const token = await googleToken(env, { code, grant_type: "authorization_code", redirect_uri: redirectUri(request) });
  if (!token.access_token || !token.refresh_token) return back(request, "erro");
  try {
    const db = await ready(env);
    const previous = await db.prepare("SELECT folder_id FROM google WHERE id = 1").first<{ folder_id: string | null }>();
    const folderId = await ensureFolder(token.access_token, previous?.folder_id);
    await db
      .prepare(
        `INSERT INTO google (id, refresh_token, email, folder_id, updated_at) VALUES (1, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET refresh_token = excluded.refresh_token, email = excluded.email,
           folder_id = excluded.folder_id, updated_at = excluded.updated_at`,
      )
      .bind(token.refresh_token, emailFromIdToken(token.id_token), folderId, Date.now())
      .run();
  } catch (error) {
    console.error("[cortex-google] connect failed", error);
    return back(request, "erro");
  }
  return back(request, "ok");
};
