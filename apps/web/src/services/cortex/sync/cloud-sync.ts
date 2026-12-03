/**
 * Córtex: continue an edit on any device.
 *
 * After every local auto-save (debounced), the project's edit goes to Cloudflare D1 and each video it
 * uses goes once to her Google Drive ("Córtex" folder). On another device the home screen lists those
 * projects; "Continuar aqui" downloads the edit and the videos, stores them like a local draft and
 * opens it through the normal recovery path.
 *
 * Conflicts: each device remembers which cloud version it last pulled or pushed. When the cloud copy
 * changed since then (she edited on the other device), the push is refused and the app says so; the
 * newer cloud version can then be opened from the home screen.
 */
import type { MediaMetadata, Project } from "@openreel/core";
import { autoSaveManager } from "../../auto-save";
import { loadMediaRecord, loadProjectMedia, saveMediaBlob } from "../../media-storage";
import { hashMediaBlob } from "../../source-transcripts/media-hash";
import { useChatHistoryStore } from "../../../stores/chat-history-store";
import { toast } from "../../../stores/notification-store";
import { DriveError, downloadFromDrive, uploadToDrive } from "./drive";
import { useCloudSyncStore } from "./sync-store";
import { packText, unpackText } from "./pack";

export { packText, unpackText };

export interface CloudProject {
  id: string;
  name: string;
  updatedAt: number;
  bytes: number;
  device: string | null;
  videos: number;
  pendingVideos: number;
  videoBytes: number;
}

interface CloudMedia {
  mediaId: string;
  hash: string;
  name: string;
  size: number;
  mime: string | null;
  metadata: MediaMetadata | null;
  driveId: string | null;
}

export interface PullProgress {
  phase: "edit" | "video";
  index: number;
  count: number;
  received: number;
  total: number;
  name?: string;
}

const BASE_KEY = "cortex-sync-base";
const STYLE_KEY = "cortex-style";
const STYLE_TIME_KEY = "cortex-style-updated";
const PUSH_DELAY_MS = 15_000;

export const deviceLabel = (): string =>
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ? "celular" : "computador";

/* ------------------------------------------------------------------ helpers */

function readBases(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(BASE_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}
export function syncedVersion(projectId: string): number {
  return readBases()[projectId] ?? 0;
}
function setBase(projectId: string, updatedAt: number): void {
  try {
    localStorage.setItem(BASE_KEY, JSON.stringify({ ...readBases(), [projectId]: updatedAt }));
  } catch {
    // Without storage the next push may report a conflict that is not one; harmless.
  }
}

async function api<T>(path: string, init?: Parameters<typeof fetch>[1]): Promise<{ status: number; body: T }> {
  const response = await fetch(path, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...(init.headers as Record<string, string>) } : init?.headers,
  });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

/* ---------------------------------------------------------------- list */

/** null when sync is not available here (local dev, database not configured). */
export async function listCloudProjects(): Promise<CloudProject[] | null> {
  try {
    const { status, body } = await api<{ projects?: CloudProject[] }>("/api/sync/projects");
    if (status !== 200 || !Array.isArray(body.projects)) return null;
    return body.projects;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- push */

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const pushing = new Map<string, Promise<void>>();
const suppressed = new Set<string>();
const warnedConflict = new Set<string>();

export function schedulePush(projectId: string, delay = PUSH_DELAY_MS): void {
  if (suppressed.has(projectId)) return;
  clearTimeout(timers.get(projectId));
  timers.set(projectId, setTimeout(() => {
    timers.delete(projectId);
    void pushProject(projectId);
  }, delay));
}

export function flushPushes(): void {
  for (const [projectId, timer] of timers) {
    clearTimeout(timer);
    timers.delete(projectId);
    void pushProject(projectId);
  }
}

/** Send the newest local snapshot of a project to the cloud, then queue its videos for Drive. */
export function pushProject(projectId: string, force = false): Promise<void> {
  const running = pushing.get(projectId);
  if (running) {
    // One push at a time per project; the newest snapshot goes after it.
    return running.then(() => pushProject(projectId, force));
  }
  const job = runPush(projectId, force)
    .catch((error: unknown) => console.warn("[cortex-sync] push failed", error))
    .finally(() => pushing.delete(projectId));
  pushing.set(projectId, job);
  return job;
}

async function runPush(projectId: string, force: boolean): Promise<void> {
  const snapshot = await autoSaveManager.latestSnapshot(projectId);
  if (!snapshot) return;
  const project = JSON.parse(snapshot.data) as Project;
  const items = project.mediaLibrary?.items ?? [];
  const hasClips = project.timeline?.tracks?.some((track) => track.clips.length > 0) ?? false;
  if (!items.length && !hasClips) return; // an untouched "Novo projeto" stays on this device

  const records = new Map((await loadProjectMedia(projectId)).map((record) => [record.id, record]));
  const media: Array<{ mediaId: string; hash: string; name: string; size: number; mime: string; metadata: unknown }> = [];
  const blobs = new Map<string, Blob>();
  for (const item of items) {
    const record = records.get(item.id);
    if (!record?.blob) continue;
    blobs.set(item.id, record.blob);
    media.push({
      mediaId: item.id,
      hash: await hashMediaBlob(record.blob),
      name: item.name,
      size: record.blob.size,
      mime: record.blob.type,
      metadata: record.metadata,
    });
  }

  const { status, body } = await api<{ media?: Array<{ mediaId: string; driveId: string | null }>; updatedAt?: number }>(
    `/api/sync/projects/${encodeURIComponent(projectId)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        name: snapshot.name,
        updatedAt: snapshot.timestamp,
        baseUpdatedAt: syncedVersion(projectId),
        device: deviceLabel(),
        data: await packText(snapshot.data),
        media,
        mediaIds: items.map((item) => item.id),
        force,
      }),
    },
  );
  if (status === 409) {
    useCloudSyncStore.getState().setProblem({ kind: "conflict", projectId, name: snapshot.name });
    if (!warnedConflict.has(projectId)) {
      warnedConflict.add(projectId);
      toast.warning(
        "Este projeto foi editado em outro aparelho",
        "As mudanças daqui não foram enviadas para não apagar as de lá. Abra a versão da nuvem na tela inicial.",
      );
    }
    return;
  }
  if (status !== 200) throw new Error(`sync PUT ${status}`);
  setBase(projectId, snapshot.timestamp);
  useCloudSyncStore.getState().markSynced(projectId);
  const problem = useCloudSyncStore.getState().problem;
  if (problem?.kind === "conflict" && problem.projectId === projectId) useCloudSyncStore.getState().setProblem(null);

  void pushChat(projectId);
  const missing = (body.media ?? []).filter((row) => !row.driveId && blobs.has(row.mediaId));
  for (const row of missing) {
    const info = media.find((item) => item.mediaId === row.mediaId)!;
    enqueueUpload({ projectId, mediaId: row.mediaId, name: info.name, hash: info.hash, blob: blobs.get(row.mediaId)! });
  }
}

/* ---------------------------------------------------------------- videos */

interface UploadJob {
  projectId: string;
  mediaId: string;
  name: string;
  hash: string;
  blob: Blob;
}

const queue: UploadJob[] = [];
let uploading = false;

function enqueueUpload(job: UploadJob): void {
  if (queue.some((item) => item.hash === job.hash && item.projectId === job.projectId)) return;
  queue.push(job);
  void drainQueue();
}

/** Start again after she connects Google Drive or the network comes back. */
export function retryUploads(projectId?: string): void {
  useCloudSyncStore.getState().setProblem(null);
  if (projectId) void pushProject(projectId);
  void drainQueue();
}

async function drainQueue(): Promise<void> {
  if (uploading) return;
  uploading = true;
  const store = useCloudSyncStore.getState();
  try {
    let done = 0;
    while (queue.length) {
      const job = queue[0];
      const count = done + queue.length;
      try {
        const extension = job.name.includes(".") ? "" : job.blob.type.startsWith("video/") ? ".mp4" : "";
        const driveId = await uploadToDrive(job.blob, {
          name: `${job.name}${extension}`,
          resumeKey: job.hash,
          onProgress: (sent, total) => store.setUpload({ projectId: job.projectId, name: job.name, index: done + 1, count, sent, total }),
        });
        const saved = await api("/api/sync/media", {
          method: "POST",
          body: JSON.stringify({ projectId: job.projectId, mediaId: job.mediaId, hash: job.hash, driveId }),
        });
        if (saved.status !== 200) throw new DriveError("O vídeo foi enviado, mas não deu para registrar. Ele será conferido de novo.");
        queue.shift();
        done++;
      } catch (error) {
        if (error instanceof DriveError && (error.code === "not-connected" || error.code === "not-configured")) {
          store.setProblem({ kind: "needs-google", projectId: job.projectId, pending: queue.length });
        } else {
          store.setProblem({ kind: "upload-failed", projectId: job.projectId, message: error instanceof Error ? error.message : "O envio do vídeo falhou." });
        }
        return; // the queue keeps its jobs; retryUploads() or the next save starts it again
      }
    }
    if (done) toast.success("Vídeos salvos no Google Drive", "Já dá para continuar este projeto em outro aparelho.");
  } finally {
    uploading = false;
    store.setUpload(null);
  }
}

/* ---------------------------------------------------------------- pull */

/**
 * Bring a cloud project to this device: its videos (from Drive, skipping ones already here) and its
 * edit, stored as the newest local draft. Returns the draft id to open with recoverFromAutoSave.
 */
export async function pullProject(projectId: string, onProgress?: (progress: PullProgress) => void, signal?: AbortSignal): Promise<string> {
  onProgress?.({ phase: "edit", index: 0, count: 0, received: 0, total: 0 });
  const { status, body } = await api<{ name?: string; updatedAt?: number; data?: string; media?: CloudMedia[]; error?: string }>(
    `/api/sync/projects/${encodeURIComponent(projectId)}`,
  );
  if (status !== 200 || !body.data || !body.updatedAt) throw new Error(body.error ?? "Não deu para baixar o projeto.");
  const project = JSON.parse(await unpackText(body.data)) as Project;
  const media = body.media ?? [];

  const toDownload: CloudMedia[] = [];
  const notUploaded: string[] = [];
  for (const item of media) {
    const local = await loadMediaRecord(item.mediaId);
    if (local?.blob && local.blob.size === item.size) {
      // Already on this device (the same video in another project): link it to this one too.
      if (local.projectId !== projectId) await saveMediaBlob(projectId, item.mediaId, local.blob, local.metadata);
      continue;
    }
    if (item.driveId) toDownload.push(item);
    else notUploaded.push(item.name);
  }
  if (notUploaded.length) {
    const one = notUploaded.length === 1;
    throw new Error(
      `${one ? "O vídeo" : "Os vídeos"} ${notUploaded.join(", ")} ainda não ${one ? "chegou" : "chegaram"} ao Google Drive. Deixe o Córtex aberto no outro aparelho até o envio terminar.`,
    );
  }

  for (const [index, item] of toDownload.entries()) {
    const blob = await downloadFromDrive(item.driveId!, {
      size: item.size,
      mime: item.mime,
      signal,
      onProgress: (received, total) => onProgress?.({ phase: "video", index: index + 1, count: toDownload.length, received, total, name: item.name }),
    });
    const file = new File([blob], item.name, { type: item.mime || blob.type });
    const metadata = item.metadata ?? project.mediaLibrary.items.find((entry) => entry.id === item.mediaId)?.metadata;
    if (!metadata) throw new Error(`Faltam os dados do vídeo ${item.name}.`);
    await saveMediaBlob(projectId, item.mediaId, file, metadata);
  }

  // Storing the draft fires "saved"; that must not bounce the same version back to the cloud.
  suppressed.add(projectId);
  try {
    const saveId = await autoSaveManager.storeSnapshot(project);
    // The next edit here is based on this cloud version, so it is not a conflict.
    setBase(projectId, body.updatedAt);
    await pullChat(projectId);
    return saveId;
  } finally {
    setTimeout(() => suppressed.delete(projectId), 1000);
  }
}

/* ------------------------------------------------------- chat and style */

async function pushChat(projectId: string): Promise<void> {
  const conversations = useChatHistoryStore.getState().conversations.filter((item) => item.projectId === projectId);
  if (!conversations.length) return;
  const updatedAt = Math.max(...conversations.map((item) => item.updatedAt));
  await api(`/api/sync/kv/${encodeURIComponent(`chat:${projectId}`)}`, {
    method: "PUT",
    body: JSON.stringify({ value: conversations, updatedAt }),
  }).catch(() => undefined);
}

async function pullChat(projectId: string): Promise<void> {
  try {
    const { status, body } = await api<{ value?: unknown }>(`/api/sync/kv/${encodeURIComponent(`chat:${projectId}`)}`);
    if (status !== 200 || !Array.isArray(body.value)) return; // nothing saved for this project yet
    const store = useChatHistoryStore.getState();
    for (const remote of body.value as Array<Parameters<typeof store.saveConversation>[0]>) {
      if (!remote || typeof remote !== "object" || remote.projectId !== projectId || !Array.isArray(remote.messages)) continue;
      const local = useChatHistoryStore.getState().conversations.find((item) => item.id === remote.id);
      if (!local || remote.updatedAt > local.updatedAt) store.saveConversation(remote);
    }
  } catch {
    // The edit is what matters; a missing conversation is not worth failing the open.
  }
}

function styleTime(): number {
  try {
    return Number(localStorage.getItem(STYLE_TIME_KEY) ?? "0") || 0;
  } catch {
    return 0;
  }
}

async function pushStyle(): Promise<void> {
  try {
    const raw = localStorage.getItem(STYLE_KEY);
    if (!raw) return;
    await api("/api/sync/kv/style", { method: "PUT", body: JSON.stringify({ value: JSON.parse(raw), updatedAt: styleTime() || Date.now() }) });
  } catch {
    // Next change tries again.
  }
}

async function pullStyle(): Promise<void> {
  try {
    const { status, body } = await api<{ value?: unknown; updatedAt?: number }>("/api/sync/kv/style");
    if (status !== 200) return;
    if (!body.value || !body.updatedAt) {
      // The cloud has no style yet: this device's becomes the shared one.
      if (localStorage.getItem(STYLE_KEY)) void pushStyle();
      return;
    }
    if (body.updatedAt > styleTime()) {
      localStorage.setItem(STYLE_KEY, JSON.stringify(body.value));
      localStorage.setItem(STYLE_TIME_KEY, String(body.updatedAt));
    } else if (body.updatedAt < styleTime()) {
      void pushStyle();
    }
  } catch {
    // Offline: the local style stays.
  }
}

/* ---------------------------------------------------------------- start */

let started = false;
export function startCloudSync(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  autoSaveManager.on("saved", (data) => {
    const event = data as { projectId?: string; unchanged?: boolean } | undefined;
    if (event?.projectId && !event.unchanged) schedulePush(event.projectId);
  });
  window.addEventListener("cortex-style-saved", () => void pushStyle());
  // Leaving the page (switching apps on the phone): send what is waiting right away.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPushes();
  });
  window.addEventListener("online", () => retryUploads());
  void pullStyle();
}
