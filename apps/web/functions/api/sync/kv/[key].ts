/**
 * Córtex: /api/sync/kv/:key — small shared values ("Meu estilo", the AI conversations of a project).
<<<<<<< HEAD
 *   GET  { value, updatedAt } (value null when nothing was saved yet)
=======
 *   GET  { value, updatedAt } or 404
>>>>>>> 1eac80937ba0bc7d4086532462002670ed0b8344
 *   PUT  { value, updatedAt }; the newest write wins
 */
import { handle, json, param, readJson, ready, SyncError, type SyncContext } from "../../../../functions-lib/cortex-sync";

type Ctx = SyncContext<{ key?: string | string[] }>;

function validKey(value: string): string {
  if (!/^(?:style|chat:[\w.-]{1,128})$/.test(value)) throw new SyncError(400, "Chave inválida.");
  return value;
}

export const onRequestGet = ({ env, params }: Ctx): Promise<Response> =>
  handle(async () => {
    const key = validKey(param(params.key));
    const db = await ready(env);
    const row = await db.prepare("SELECT value, updated_at FROM kv WHERE key = ?").bind(key).first<{ value: string; updated_at: number }>();
<<<<<<< HEAD
    // Nothing saved yet is a normal answer, not an error (a 404 showed up red in the console).
    if (!row) return json({ value: null, updatedAt: 0 });
=======
    if (!row) return json({ value: null, updatedAt: 0 }, 404);
>>>>>>> 1eac80937ba0bc7d4086532462002670ed0b8344
    return json({ value: JSON.parse(row.value), updatedAt: row.updated_at });
  });

export const onRequestPut = ({ request, env, params }: Ctx): Promise<Response> =>
  handle(async () => {
    const key = validKey(param(params.key));
    const body = await readJson<{ value?: unknown; updatedAt?: number }>(request, 1_500_000);
    const updatedAt = Number(body.updatedAt);
    if (!Number.isFinite(updatedAt) || updatedAt <= 0 || body.value === undefined) throw new SyncError(400, "Dados inválidos.");
    const db = await ready(env);
    await db
      .prepare(
        `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
         WHERE excluded.updated_at >= kv.updated_at`,
      )
      .bind(key, JSON.stringify(body.value), updatedAt)
      .run();
    return json({ ok: true });
  });
