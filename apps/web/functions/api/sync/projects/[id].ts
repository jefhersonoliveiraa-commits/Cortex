/**
 * Córtex: /api/sync/projects/:id
 *   GET     the saved edit (gzipped JSON, base64) and its videos (with their Drive file ids)
 *   PUT     save the edit; refused with 409 when the cloud copy is newer, unless `force`
 *   DELETE  hide it from the cloud list (the Drive files stay in her Drive)
 */
import {
  handle,
  json,
  MAX_CHUNK_CHARS,
  MAX_CHUNKS,
  param,
  readJson,
  ready,
  SyncError,
  validId,
  type SyncContext,
} from "../../../../functions-lib/cortex-sync";

interface MediaIn {
  mediaId: string;
  hash: string;
  name: string;
  size: number;
  mime?: string;
  metadata?: unknown;
}

interface PutBody {
  name?: string;
  updatedAt?: number;
  /** The cloud version this device last pulled or pushed (0 = never). */
  baseUpdatedAt?: number;
  device?: string;
  data?: string;
  media?: MediaIn[];
  /** Every video id the project still uses, including ones this device has no copy of. */
  mediaIds?: string[];
  force?: boolean;
}

interface MediaRow {
  media_id: string;
  hash: string;
  name: string;
  size: number;
  mime: string | null;
  metadata: string | null;
  drive_id: string | null;
}

type Ctx = SyncContext<{ id?: string | string[] }>;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

export const onRequestGet = ({ env, params }: Ctx): Promise<Response> =>
  handle(async () => {
    const id = validId(param(params.id));
    const db = await ready(env);
    const project = await db
      .prepare("SELECT id, name, updated_at, chunks, device FROM projects WHERE id = ? AND deleted = 0")
      .bind(id)
      .first<{ id: string; name: string; updated_at: number; chunks: number; device: string | null }>();
    if (!project) throw new SyncError(404, "Projeto não encontrado na nuvem.");
    const [chunks, media] = await Promise.all([
      db.prepare("SELECT idx, data FROM project_chunks WHERE project_id = ? ORDER BY idx").bind(id).all<{ idx: number; data: string }>(),
      db.prepare("SELECT media_id, hash, name, size, mime, metadata, drive_id FROM media WHERE project_id = ?").bind(id).all<MediaRow>(),
    ]);
    const parts = chunks.results ?? [];
    if (parts.length !== project.chunks) throw new SyncError(409, "O projeto ainda está sendo salvo. Tente de novo em instantes.");
    return json({
      id: project.id,
      name: project.name,
      updatedAt: project.updated_at,
      device: project.device,
      data: parts.map((part) => part.data).join(""),
      media: (media.results ?? []).map((row) => ({
        mediaId: row.media_id,
        hash: row.hash,
        name: row.name,
        size: row.size,
        mime: row.mime,
        metadata: row.metadata ? JSON.parse(row.metadata) : null,
        driveId: row.drive_id,
      })),
    });
  });

export const onRequestPut = ({ request, env, params }: Ctx): Promise<Response> =>
  handle(async () => {
    const id = validId(param(params.id));
    const body = await readJson<PutBody>(request, MAX_CHUNK_CHARS * MAX_CHUNKS + 2_000_000);
    const data = typeof body.data === "string" ? body.data : "";
    if (!data || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new SyncError(400, "Projeto vazio ou inválido.");
    const updatedAt = Number(body.updatedAt);
    if (!Number.isFinite(updatedAt) || updatedAt <= 0) throw new SyncError(400, "Data de edição inválida.");
    const chunks: string[] = [];
    for (let at = 0; at < data.length; at += MAX_CHUNK_CHARS) chunks.push(data.slice(at, at + MAX_CHUNK_CHARS));
    if (chunks.length > MAX_CHUNKS) throw new SyncError(413, "O projeto é grande demais para sincronizar.");

    const db = await ready(env);
    const current = await db.prepare("SELECT updated_at FROM projects WHERE id = ?").bind(id).first<{ updated_at: number }>();
    // Someone saved from another device after this one last synced: never overwrite that silently.
    const base = Number(body.baseUpdatedAt) || 0;
    if (current && current.updated_at > base && current.updated_at !== updatedAt && !body.force) {
      return json({ conflict: true, updatedAt: current.updated_at }, 409);
    }

    const media = (Array.isArray(body.media) ? body.media : []).slice(0, 500).map((item) => ({
      mediaId: validId(item.mediaId, "mídia"),
      hash: text(item.hash, 200),
      name: text(item.name, 300) || "vídeo",
      size: Math.max(0, Math.floor(Number(item.size) || 0)),
      mime: text(item.mime, 100) || null,
      metadata: item.metadata == null ? null : JSON.stringify(item.metadata).slice(0, 20_000),
    }));
    const now = Date.now();
    const statements = [
      db.prepare("DELETE FROM project_chunks WHERE project_id = ?").bind(id),
      ...chunks.map((chunk, idx) => db.prepare("INSERT INTO project_chunks (project_id, idx, data) VALUES (?, ?, ?)").bind(id, idx, chunk)),
      db
        .prepare(
          `INSERT INTO projects (id, name, updated_at, chunks, bytes, device, deleted) VALUES (?, ?, ?, ?, ?, ?, 0)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, chunks = excluded.chunks,
             bytes = excluded.bytes, device = excluded.device, deleted = 0`,
        )
        .bind(id, text(body.name, 200) || "Projeto", updatedAt, chunks.length, data.length, text(body.device, 60) || null),
      // A video whose content changed (same id, new hash) must be uploaded again.
      ...media.map((item) =>
        db
          .prepare(
            `INSERT INTO media (project_id, media_id, hash, name, size, mime, metadata, drive_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
             ON CONFLICT(project_id, media_id) DO UPDATE SET
               drive_id = CASE WHEN media.hash = excluded.hash THEN media.drive_id ELSE NULL END,
               hash = excluded.hash, name = excluded.name, size = excluded.size, mime = excluded.mime,
               metadata = excluded.metadata, updated_at = excluded.updated_at`,
          )
          .bind(id, item.mediaId, item.hash, item.name, item.size, item.mime, item.metadata, now),
      ),
    ];
    const keep = [...new Set([...media.map((item) => item.mediaId), ...(Array.isArray(body.mediaIds) ? body.mediaIds : []).slice(0, 500).map((value) => validId(value, "mídia"))])];
    if (keep.length) {
      statements.push(
        db
          .prepare(`DELETE FROM media WHERE project_id = ? AND media_id NOT IN (${keep.map(() => "?").join(",")})`)
          .bind(id, ...keep),
      );
    } else {
      statements.push(db.prepare("DELETE FROM media WHERE project_id = ?").bind(id));
    }
    // One batch is one transaction: the cloud never holds half a project.
    await db.batch(statements);

    // The same video may already be in Drive from another project (same content hash): reuse it.
    await db
      .prepare(
        `UPDATE media SET drive_id = (SELECT o.drive_id FROM media o WHERE o.hash = media.hash AND o.drive_id IS NOT NULL LIMIT 1)
          WHERE project_id = ? AND drive_id IS NULL AND hash != ''`,
      )
      .bind(id)
      .run();
    const rows = await db.prepare("SELECT media_id, drive_id FROM media WHERE project_id = ?").bind(id).all<{ media_id: string; drive_id: string | null }>();
    return json({ ok: true, updatedAt, media: (rows.results ?? []).map((row) => ({ mediaId: row.media_id, driveId: row.drive_id })) });
  });

export const onRequestDelete = ({ env, params }: Ctx): Promise<Response> =>
  handle(async () => {
    const id = validId(param(params.id));
    const db = await ready(env);
    await db.batch([
      db.prepare("UPDATE projects SET deleted = 1 WHERE id = ?").bind(id),
      db.prepare("DELETE FROM project_chunks WHERE project_id = ?").bind(id),
    ]);
    return json({ ok: true });
  });
