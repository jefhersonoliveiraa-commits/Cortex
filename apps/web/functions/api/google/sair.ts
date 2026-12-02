/** Córtex: POST /api/google/sair — disconnect Google Drive (the files already there stay in her Drive). */
import { handle, json, ready, type SyncContext } from "../../../functions-lib/cortex-sync";

export const onRequestPost = ({ env }: SyncContext): Promise<Response> =>
  handle(async () => {
    const db = await ready(env);
    const row = await db.prepare("SELECT refresh_token FROM google WHERE id = 1").first<{ refresh_token: string }>();
    if (row) {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(row.refresh_token)}`, { method: "POST" }).catch(() => undefined);
      await db.prepare("DELETE FROM google WHERE id = 1").run();
    }
    return json({ ok: true });
  });
