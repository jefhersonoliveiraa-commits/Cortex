/** Córtex: POST /api/sync/media — record the Drive file that now holds one of a project's videos. */
import { handle, json, readJson, ready, SyncError, validId, type SyncContext } from "../../../functions-lib/cortex-sync";

export const onRequestPost = ({ request, env }: SyncContext): Promise<Response> =>
  handle(async () => {
    const body = await readJson<{ projectId?: string; mediaId?: string; hash?: string; driveId?: string }>(request, 10_000);
    const projectId = validId(body.projectId, "projeto");
    const mediaId = validId(body.mediaId, "mídia");
    const driveId = validId(body.driveId, "arquivo do Drive");
    const db = await ready(env);
    // Every project row holding the same content points at the uploaded file.
    const hash = typeof body.hash === "string" ? body.hash.slice(0, 200) : "";
    await db
      .prepare("UPDATE media SET drive_id = ?, updated_at = ? WHERE (project_id = ? AND media_id = ?) OR (? != '' AND hash = ?)")
      .bind(driveId, Date.now(), projectId, mediaId, hash, hash)
      .run();
    const row = await db.prepare("SELECT drive_id FROM media WHERE project_id = ? AND media_id = ?").bind(projectId, mediaId).first();
    if (!row) throw new SyncError(404, "Vídeo não encontrado no projeto da nuvem.");
    return json({ ok: true });
  });
