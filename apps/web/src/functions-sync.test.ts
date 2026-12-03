/**
 * Córtex: the cross-device sync endpoints, run against a real SQLite database (node:sqlite) behind a
 * tiny D1-shaped adapter. No network.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { onRequestGet as listProjects } from "../functions/api/sync/projects/index";
import { onRequestDelete, onRequestGet, onRequestPut } from "../functions/api/sync/projects/[id]";
import { onRequestPost as setMedia } from "../functions/api/sync/media";
import { onRequestGet as getKv, onRequestPut as putKv } from "../functions/api/sync/kv/[key]";
import { onRequestGet as googleToken } from "../functions/api/google/token";
import type { D1Database, D1PreparedStatement, SyncEnv } from "../functions-lib/cortex-sync";
import { packText, unpackText } from "./services/cortex/sync/pack";

// Vite does not know node:sqlite (Node 22.5+); load it the CommonJS way.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): { get(...v: never[]): unknown; all(...v: never[]): unknown[]; run(...v: never[]): unknown };
    exec(sql: string): void;
  };
};

function fakeD1(): D1Database {
  const sqlite = new DatabaseSync(":memory:");
  const statement = (sql: string, values: unknown[] = []): D1PreparedStatement & { exec(): unknown } => ({
    bind: (...next: unknown[]) => statement(sql, next),
    first: async <T,>() => (sqlite.prepare(sql).get(...(values as never[])) as T) ?? null,
    all: async <T,>() => ({ results: sqlite.prepare(sql).all(...(values as never[])) as T[] }),
    run: async () => sqlite.prepare(sql).run(...(values as never[])),
    exec: () => sqlite.prepare(sql).run(...(values as never[])),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => {
      sqlite.exec("BEGIN");
      try {
        const out = statements.map((item) => (item as ReturnType<typeof statement>).exec());
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    exec: async (sql) => sqlite.exec(sql),
  };
}

const SITE = "https://cortex.pages.dev";
const req = (path: string, method = "GET", body?: unknown) =>
  new Request(`${SITE}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "Content-Type": "application/json" } });

async function put(env: SyncEnv, id: string, body: Record<string, unknown>) {
  const res = await onRequestPut({ request: req(`/api/sync/projects/${id}`, "PUT", body), env, params: { id } });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const media = (mediaId: string, hash: string) => ({ mediaId, hash, name: `${mediaId}.mp4`, size: 1000, mime: "video/mp4", metadata: { duration: 10 } });

describe("cloud sync API", () => {
  it("saves and returns a project, split in chunks, with its videos", async () => {
    const env: SyncEnv = { DB: fakeD1() };
    const data = await packText(JSON.stringify({ id: "p1", name: "Vlog", big: "x".repeat(4_000_000) + Math.random() }));
    const saved = await put(env, "p1", { name: "Vlog", updatedAt: 100, baseUpdatedAt: 0, device: "computador", data, media: [media("m1", "h1")] });
    expect(saved.status).toBe(200);
    expect(saved.body.media).toEqual([{ mediaId: "m1", driveId: null }]);

    const res = await onRequestGet({ request: req("/api/sync/projects/p1"), env, params: { id: "p1" } });
    const body = (await res.json()) as { data: string; name: string; media: Array<{ driveId: string | null; metadata: unknown }> };
    expect(body.name).toBe("Vlog");
    expect(body.data).toBe(data);
    expect(JSON.parse(await unpackText(body.data)).name).toBe("Vlog");
    expect(body.media[0].metadata).toEqual({ duration: 10 });

    const list = (await (await listProjects({ request: req("/api/sync/projects"), env, params: {} })).json()) as { projects: Array<Record<string, unknown>> };
    expect(list.projects).toMatchObject([{ id: "p1", name: "Vlog", device: "computador", videos: 1, pendingVideos: 1, videoBytes: 1000 }]);
  });

  it("refuses to overwrite a newer edit from the other device unless forced", async () => {
    const env: SyncEnv = { DB: fakeD1() };
    const data = await packText("{}");
    expect((await put(env, "p1", { name: "A", updatedAt: 100, baseUpdatedAt: 0, data })).status).toBe(200);
    // The phone pulled version 100 and saved 200.
    expect((await put(env, "p1", { name: "A", updatedAt: 200, baseUpdatedAt: 100, data })).status).toBe(200);
    // The computer still thinks 100 is the latest.
    const stale = await put(env, "p1", { name: "A", updatedAt: 150, baseUpdatedAt: 100, data });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ conflict: true, updatedAt: 200 });
    expect((await put(env, "p1", { name: "A", updatedAt: 150, baseUpdatedAt: 100, data, force: true })).status).toBe(200);
  });

  it("keeps the Drive file of an unchanged video, forgets it when the content changes, and reuses it across projects", async () => {
    const env: SyncEnv = { DB: fakeD1() };
    const data = await packText("{}");
    await put(env, "p1", { name: "A", updatedAt: 1, data, media: [media("m1", "h1"), media("m2", "h2")] });
    const posted = await setMedia({ request: req("/api/sync/media", "POST", { projectId: "p1", mediaId: "m1", hash: "h1", driveId: "drive-1" }), env, params: {} });
    expect(posted.status).toBe(200);

    let saved = await put(env, "p1", { name: "A", updatedAt: 2, baseUpdatedAt: 1, data, media: [media("m1", "h1")], mediaIds: ["m1", "m2"] });
    expect(saved.body.media).toEqual(expect.arrayContaining([{ mediaId: "m1", driveId: "drive-1" }, { mediaId: "m2", driveId: null }]));

    saved = await put(env, "p1", { name: "A", updatedAt: 3, baseUpdatedAt: 2, data, media: [media("m1", "h1-new")] });
    expect(saved.body.media).toEqual([{ mediaId: "m1", driveId: null }]);

    await setMedia({ request: req("/api/sync/media", "POST", { projectId: "p1", mediaId: "m1", hash: "h1-new", driveId: "drive-2" }), env, params: {} });
    const other = await put(env, "p2", { name: "B", updatedAt: 1, data, media: [media("x9", "h1-new")] });
    expect(other.body.media).toEqual([{ mediaId: "x9", driveId: "drive-2" }]);
  });

  it("hides a deleted project and validates ids", async () => {
    const env: SyncEnv = { DB: fakeD1() };
    await put(env, "p1", { name: "A", updatedAt: 1, data: await packText("{}") });
    await onRequestDelete({ request: req("/api/sync/projects/p1", "DELETE"), env, params: { id: "p1" } });
    const list = (await (await listProjects({ request: req("/api/sync/projects"), env, params: {} })).json()) as { projects: unknown[] };
    expect(list.projects).toEqual([]);
    expect((await put(env, "../x", { name: "A", updatedAt: 1, data: "AA==" })).status).toBe(400);
  });

  it("keeps the newest Meu estilo", async () => {
    const env: SyncEnv = { DB: fakeD1() };
    const write = (value: unknown, updatedAt: number) => putKv({ request: req("/api/sync/kv/style", "PUT", { value, updatedAt }), env, params: { key: "style" } });
    await write({ pace: "rapido" }, 200);
    await write({ pace: "calmo" }, 100);
    const res = (await (await getKv({ request: req("/api/sync/kv/style"), env, params: { key: "style" } })).json()) as { value: unknown };
    expect(res.value).toEqual({ pace: "rapido" });
<<<<<<< HEAD
    const empty = await getKv({ request: req("/api/sync/kv/chat:p9"), env, params: { key: "chat:p9" } });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ value: null, updatedAt: 0 });
=======
>>>>>>> 1eac80937ba0bc7d4086532462002670ed0b8344
    expect((await putKv({ request: req("/api/sync/kv/other", "PUT", { value: 1, updatedAt: 1 }), env, params: { key: "other" } })).status).toBe(400);
  });

  it("says when Google is not set up or not connected", async () => {
    const off = (await (await googleToken({ request: req("/api/google/token"), env: { DB: fakeD1() }, params: {} })).json()) as Record<string, unknown>;
    expect(off).toEqual({ configured: false, connected: false });
    const env: SyncEnv = { DB: fakeD1(), GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" };
    const notYet = (await (await googleToken({ request: req("/api/google/token"), env, params: {} })).json()) as Record<string, unknown>;
    expect(notYet).toEqual({ configured: true, connected: false });
  });
});
