/**
 * Córtex: her Google Drive as the home of the project videos.
 *
 * The browser talks to Google directly: uploads use Drive's resumable protocol in 8 MiB pieces (a
 * dropped connection or a closed tab resumes where it stopped), downloads come back in 16 MiB ranges.
 * The access token comes from /api/google/token, which keeps the long-lived refresh token in
 * Cloudflare, so she connects Google once and every device can use it.
 */

export interface DriveStatus {
  configured: boolean;
  connected: boolean;
  email?: string | null;
}

interface TokenInfo {
  accessToken: string;
  expiresAt: number;
  folderId: string;
}

const UPLOAD_PIECE = 8 * 1024 * 1024; // a multiple of 256 KiB, as Drive requires
const DOWNLOAD_PIECE = 16 * 1024 * 1024;
const RESUME_KEY = "cortex-drive-uploads";

let token: TokenInfo | null = null;
let pendingToken: Promise<TokenInfo> | null = null;
let lastStatus: DriveStatus | null = null;

export class DriveError extends Error {
  constructor(message: string, readonly code: "not-connected" | "not-configured" | "quota" | "network" | "missing" | "other" = "other") {
    super(message);
  }
}

async function fetchToken(): Promise<TokenInfo> {
  const response = await fetch("/api/google/token", { credentials: "same-origin", cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as {
    configured?: boolean;
    connected?: boolean;
    email?: string | null;
    accessToken?: string;
    expiresAt?: number;
    folderId?: string;
  };
  lastStatus = { configured: Boolean(body.configured), connected: Boolean(body.connected), email: body.email ?? null };
  if (!body.configured) throw new DriveError("O Google Drive ainda não foi configurado no Córtex.", "not-configured");
  if (!body.connected || !body.accessToken || !body.folderId) throw new DriveError("Conecte o Google Drive para levar os vídeos.", "not-connected");
  return { accessToken: body.accessToken, expiresAt: body.expiresAt ?? Date.now() + 30 * 60_000, folderId: body.folderId };
}

export async function getToken(force = false): Promise<TokenInfo> {
  if (!force && token && token.expiresAt > Date.now() + 60_000) return token;
  pendingToken ??= fetchToken()
    .then((info) => (token = info))
    .finally(() => {
      pendingToken = null;
    });
  return pendingToken;
}

export async function driveStatus(): Promise<DriveStatus> {
  try {
    await getToken();
  } catch {
    // lastStatus says why.
  }
  return lastStatus ?? { configured: false, connected: false };
}

export function connectGoogleDrive(): void {
  window.location.assign("/api/google/entrar");
}

export async function disconnectGoogleDrive(): Promise<void> {
  await fetch("/api/google/sair", { method: "POST", credentials: "same-origin" });
  token = null;
  lastStatus = lastStatus ? { ...lastStatus, connected: false, email: null } : null;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Cancelado", "AbortError"));
    }, { once: true });
  });

function readResume(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(RESUME_KEY) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}
function writeResume(key: string, session: string | null): void {
  try {
    const all = readResume();
    if (session) all[key] = session;
    else delete all[key];
    localStorage.setItem(RESUME_KEY, JSON.stringify(all));
  } catch {
    // A lost resume point only means starting this file over.
  }
}

async function authorized(url: string, init: NonNullable<Parameters<typeof fetch>[1]> = {}, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const { accessToken } = await getToken(attempt > 0);
    const response = await fetch(url, { ...init, signal, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${accessToken}` } });
    if (response.status === 401 && attempt === 0) continue;
    return response;
  }
}

async function failure(response: Response, fallback: string): Promise<DriveError> {
  const text = await response.text().catch(() => "");
  if (response.status === 403 && /storageQuotaExceeded|quotaExceeded/i.test(text)) {
    return new DriveError("O Google Drive está cheio. Libere espaço no Drive para continuar enviando.", "quota");
  }
  if (response.status === 404) return new DriveError("O vídeo não está mais no Google Drive.", "missing");
  return new DriveError(`${fallback} (Google ${response.status})`);
}

/** Where an interrupted upload stopped: the next byte to send, or the finished file's id. */
async function uploadState(session: string, size: number): Promise<{ offset: number } | { id: string } | null> {
  const response = await fetch(session, { method: "PUT", headers: { "Content-Range": `bytes */${size}` } }).catch(() => null);
  if (!response) return null;
  if (response.status === 200 || response.status === 201) return { id: ((await response.json()) as { id: string }).id };
  if (response.status === 308) {
    const range = response.headers.get("Range");
    const end = range ? Number(range.split("-")[1]) : -1;
    return { offset: Number.isFinite(end) ? end + 1 : 0 };
  }
  return null; // expired (404/410): start over
}

/**
 * Upload a video to the "Córtex" folder. `resumeKey` identifies the content (its hash), so the same
 * file picks up where it stopped even after the page was closed. Returns the Drive file id.
 */
export async function uploadToDrive(
  blob: Blob,
  options: { name: string; resumeKey: string; onProgress?: (sent: number, total: number) => void; signal?: AbortSignal },
): Promise<string> {
  const size = blob.size;
  const mime = blob.type || "application/octet-stream";
  let session: string | null = readResume()[options.resumeKey] ?? null;
  let offset = 0;

  if (session) {
    const state = await uploadState(session, size);
    if (state && "id" in state) {
      writeResume(options.resumeKey, null);
      return state.id;
    }
    if (state) offset = state.offset;
    else session = null;
  }

  if (!session) {
    const { folderId } = await getToken();
    const start = await authorized(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": mime,
          "X-Upload-Content-Length": String(size),
        },
        body: JSON.stringify({ name: options.name, parents: [folderId], mimeType: mime }),
      },
      options.signal,
    );
    if (!start.ok) throw await failure(start, "Não foi possível começar o envio do vídeo");
    session = start.headers.get("Location");
    if (!session) throw new DriveError("O Google Drive não aceitou o envio do vídeo.");
    writeResume(options.resumeKey, session);
    offset = 0;
  }

  const url: string = session;
  let retries = 0;
  options.onProgress?.(offset, size);
  while (offset < size || size === 0) {
    const end = Math.min(offset + UPLOAD_PIECE, size);
    let response: Response | null = null;
    try {
      response = await fetch(url, {
        method: "PUT",
        signal: options.signal,
        headers: { "Content-Range": size === 0 ? "bytes */0" : `bytes ${offset}-${end - 1}/${size}` },
        body: blob.slice(offset, end),
      });
    } catch (error) {
      if ((error as Error).name === "AbortError") throw error;
      response = null;
    }
    if (response && (response.status === 200 || response.status === 201)) {
      writeResume(options.resumeKey, null);
      options.onProgress?.(size, size);
      return ((await response.json()) as { id: string }).id;
    }
    if (response && response.status === 308) {
      const range = response.headers.get("Range");
      offset = range ? Number(range.split("-")[1]) + 1 : end;
      retries = 0;
      options.onProgress?.(offset, size);
      continue;
    }
    if (response && response.status < 500 && response.status !== 408 && response.status !== 429) {
      writeResume(options.resumeKey, null);
      throw await failure(response, "O envio do vídeo falhou");
    }
    // Network drop or a Google hiccup: wait, ask Drive where it stopped and go on from there.
    if (++retries > 8) throw new DriveError("A conexão caiu durante o envio. Ele continua de onde parou na próxima vez.", "network");
    await sleep(Math.min(30_000, 1000 * 2 ** retries), options.signal);
    const state = await uploadState(url, size);
    if (state && "id" in state) {
      writeResume(options.resumeKey, null);
      return state.id;
    }
    if (!state) {
      writeResume(options.resumeKey, null);
      throw new DriveError("O envio expirou. Ele recomeça na próxima vez.", "network");
    }
    offset = state.offset;
  }
  throw new DriveError("O envio do vídeo não terminou.");
}

/** Download a video from Drive in ranges; the parts stay disk-backed in the browser, not in memory. */
export async function downloadFromDrive(
  fileId: string,
  options: { size: number; mime?: string | null; onProgress?: (received: number, total: number) => void; signal?: AbortSignal },
): Promise<Blob> {
  const parts: Blob[] = [];
  let received = 0;
  const total = options.size;
  let retries = 0;
  while (received < total || (total === 0 && parts.length === 0)) {
    const end = total ? Math.min(received + DOWNLOAD_PIECE, total) - 1 : 0;
    let response: Response | null = null;
    try {
      response = await authorized(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
        { headers: total ? { Range: `bytes=${received}-${end}` } : {} },
        options.signal,
      );
    } catch (error) {
      if ((error as Error).name === "AbortError" || error instanceof DriveError) throw error;
      response = null;
    }
    if (response && (response.status === 206 || response.status === 200)) {
      const piece = await response.blob();
      parts.push(piece);
      received += piece.size;
      retries = 0;
      options.onProgress?.(received, total);
      if (response.status === 200 || piece.size === 0) break; // whole file in one answer
      continue;
    }
    if (response && response.status < 500 && response.status !== 429) throw await failure(response, "Não foi possível baixar o vídeo");
    if (++retries > 6) throw new DriveError("A conexão caiu ao baixar o vídeo. Tente de novo.", "network");
    await sleep(Math.min(20_000, 1000 * 2 ** retries), options.signal);
  }
  return new Blob(parts, { type: options.mime || parts[0]?.type || "video/mp4" });
}
