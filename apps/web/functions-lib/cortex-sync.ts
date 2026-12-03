/**
 * Córtex: shared pieces of the cross-device sync (Cloudflare D1 + her Google Drive).
 *
 * D1 keeps the edit itself (the project JSON, gzipped and split in chunks), "Meu estilo", the AI
 * conversations and which Drive file holds each video. The videos never pass through Cloudflare: the
 * browser sends them straight to a "Córtex" folder in her Google Drive and downloads them from there.
 *
 * The whole site sits behind the shared login (functions/_middleware.ts), so these endpoints need no
 * extra check of their own.
 *
 * Bindings / secrets (Cloudflare Pages → cortex → Settings):
 *   DB                    D1 database "cortex-sync" (wrangler.toml)
 *   GOOGLE_CLIENT_ID      OAuth client of type "Web application" (Google Cloud console)
 *   GOOGLE_CLIENT_SECRET  its secret
 */

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
}
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<unknown>;
}
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
  exec(sql: string): Promise<unknown>;
}

export interface SyncEnv {
  DB?: D1Database;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export interface SyncContext<P = Record<string, string | string[]>> {
  request: Request;
  env: SyncEnv;
  params: P;
}

/** A gzipped project is split into chunks below D1's 2 MB value limit. */
export const MAX_CHUNK_CHARS = 1_500_000;
/** Big projects (long transcripts) still fit; anything larger is refused instead of half-written. */
export const MAX_CHUNKS = 40;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL, chunks INTEGER NOT NULL, bytes INTEGER NOT NULL, device TEXT, deleted INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS project_chunks (project_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (project_id, idx))",
  "CREATE TABLE IF NOT EXISTS media (project_id TEXT NOT NULL, media_id TEXT NOT NULL, hash TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT, metadata TEXT, drive_id TEXT, updated_at INTEGER NOT NULL, PRIMARY KEY (project_id, media_id))",
  "CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS google (id INTEGER PRIMARY KEY CHECK (id = 1), refresh_token TEXT NOT NULL, email TEXT, folder_id TEXT, updated_at INTEGER NOT NULL)",
];

const schemaReady = new WeakMap<D1Database, Promise<void>>();
/** The database exists (wrangler.toml); its tables are created on first use. */
export async function ready(env: SyncEnv): Promise<D1Database> {
  const db = env.DB;
  if (!db) throw new SyncError(503, "A sincronização ainda não está configurada (banco D1 ausente).");
  let pending = schemaReady.get(db);
  if (!pending) {
    pending = db.batch(SCHEMA.map((sql) => db.prepare(sql))).then(() => undefined);
    schemaReady.set(db, pending);
    pending.catch(() => schemaReady.delete(db));
  }
  await pending;
  return db;
}

export class SyncError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function handle(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SyncError) return json({ error: error.message }, error.status);
    console.error("[cortex-sync]", error);
    return json({ error: "Erro no servidor de sincronização." }, 500);
  }
}

export async function readJson<T>(request: Request, maxBytes: number): Promise<T> {
  const length = Number(request.headers.get("Content-Length") ?? "0");
  if (length > maxBytes) throw new SyncError(413, "O projeto é grande demais para sincronizar.");
  const text = await request.text();
  if (text.length > maxBytes) throw new SyncError(413, "O projeto é grande demais para sincronizar.");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new SyncError(400, "Dados inválidos.");
  }
}

/** Ids come from the app (uuid-like); anything else is refused before it reaches SQL or a URL. */
export function validId(value: unknown, label = "id"): string {
  if (typeof value !== "string" || !/^[\w.:-]{1,128}$/.test(value)) throw new SyncError(400, `${label} inválido.`);
  return value;
}

export const param = (value: string | string[] | undefined): string => (Array.isArray(value) ? value.join("/") : value ?? "");

/* ---------------------------------------------------------------- Google */

export const GOOGLE_SCOPE = "https://www.googleapis.com/auth/drive.file openid email";
export const FOLDER_NAME = "Córtex";
export const STATE_COOKIE = "cortex_google_estado";

export function googleConfigured(env: SyncEnv): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}

export function redirectUri(request: Request): string {
  return new URL("/api/google/retorno", request.url).toString();
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export async function googleToken(env: SyncEnv, body: Record<string, string>): Promise<TokenResponse> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!.trim(),
      client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
      ...body,
    }),
  });
  const data = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok && !data.error) data.error = `http_${response.status}`;
  return data;
}

/** The e-mail in Google's id_token (already verified by TLS to Google; only shown to the user). */
export function emailFromIdToken(idToken: string | undefined): string | null {
  const payload = idToken?.split(".")[1];
  if (!payload) return null;
  try {
    const decoded = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { email?: unknown };
    return typeof decoded.email === "string" ? decoded.email : null;
  } catch {
    return null;
  }
}

/** Find the "Córtex" folder this app created earlier, or create it. */
export async function ensureFolder(accessToken: string, known: string | null | undefined): Promise<string> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  if (known) {
    const check = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(known)}?fields=id,trashed`, { headers });
    if (check.ok && !((await check.json()) as { trashed?: boolean }).trashed) return known;
  }
  const q = encodeURIComponent(`name = '${FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  const found = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&spaces=drive`, { headers });
  if (found.ok) {
    const id = ((await found.json()) as { files?: Array<{ id: string }> }).files?.[0]?.id;
    if (id) return id;
  }
  const created = await fetch("https://www.googleapis.com/drive/v3/files?fields=id", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }),
  });
  if (!created.ok) throw new SyncError(502, "Não foi possível criar a pasta Córtex no Google Drive.");
  return ((await created.json()) as { id: string }).id;
}
