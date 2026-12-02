/** Córtex: GET /api/sync/projects — the projects saved in the cloud, newest first. */
import { handle, json, ready, type SyncContext } from "../../../../functions-lib/cortex-sync";

interface Row {
  id: string;
  name: string;
  updated_at: number;
  bytes: number;
  device: string | null;
  videos: number;
  pending: number;
  video_bytes: number;
}

export const onRequestGet = ({ env }: SyncContext): Promise<Response> =>
  handle(async () => {
    const db = await ready(env);
    const { results = [] } = await db
      .prepare(
        `SELECT p.id, p.name, p.updated_at, p.bytes, p.device,
                COUNT(m.media_id) AS videos,
                SUM(CASE WHEN m.media_id IS NOT NULL AND m.drive_id IS NULL THEN 1 ELSE 0 END) AS pending,
                COALESCE(SUM(m.size), 0) AS video_bytes
           FROM projects p LEFT JOIN media m ON m.project_id = p.id
          WHERE p.deleted = 0
          GROUP BY p.id
          ORDER BY p.updated_at DESC
          LIMIT 200`,
      )
      .all<Row>();
    return json({
      projects: results.map((row) => ({
        id: row.id,
        name: row.name,
        updatedAt: row.updated_at,
        bytes: row.bytes,
        device: row.device,
        videos: row.videos,
        pendingVideos: row.pending ?? 0,
        videoBytes: row.video_bytes,
      })),
    });
  });
