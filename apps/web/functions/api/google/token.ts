/**
 * Córtex: GET /api/google/token — a fresh, short-lived Drive access token for this browser.
 * The refresh token never leaves Cloudflare. { connected: false } when Drive is not connected yet.
 */
import { ensureFolder, googleConfigured, googleToken, handle, json, ready, type SyncContext } from "../../../functions-lib/cortex-sync";

export const onRequestGet = ({ env }: SyncContext): Promise<Response> =>
  handle(async () => {
    if (!googleConfigured(env)) return json({ configured: false, connected: false });
    const db = await ready(env);
    const row = await db
      .prepare("SELECT refresh_token, email, folder_id FROM google WHERE id = 1")
      .first<{ refresh_token: string; email: string | null; folder_id: string | null }>();
    if (!row) return json({ configured: true, connected: false });
    const token = await googleToken(env, { refresh_token: row.refresh_token, grant_type: "refresh_token" });
    if (!token.access_token) {
      // Revoked in her Google account (or the app was reset): she needs to connect again.
      if (token.error === "invalid_grant") await db.prepare("DELETE FROM google WHERE id = 1").run();
      return json({ configured: true, connected: false, error: token.error ?? "token" });
    }
    let folderId = row.folder_id;
    if (!folderId) {
      folderId = await ensureFolder(token.access_token, null);
      await db.prepare("UPDATE google SET folder_id = ? WHERE id = 1").bind(folderId).run();
    }
    return json({
      configured: true,
      connected: true,
      email: row.email,
      folderId,
      accessToken: token.access_token,
      expiresAt: Date.now() + Math.max(60, (token.expires_in ?? 3600) - 120) * 1000,
    });
  });
