/**
 * Córtex: cloud transcription client (runs inside the Whisper web worker).
 *
 * Takes the 16 kHz mono samples the app already prepares for Whisper, splits them into
 * ~1 minute pieces at quiet moments (so words are not cut in half), sends each piece to
 * /api/transcribe (Cloudflare Workers AI, free daily quota) and stitches the result back
 * into the `{ text, chunks }` shape the local Whisper pipeline returns.
 *
 * Only audio leaves the device — never the video.
 */

export const CLOUD_SAMPLE_RATE = 16_000;
/** Target length of each uploaded piece. ~1.9 MB WAV / ~2.6 MB base64. */
export const CLOUD_CHUNK_SECONDS = 60;
/** How far around each target cut we look for silence. */
const SPLIT_SEARCH_SECONDS = 5;
/** Window used to measure loudness while searching for silence. */
const RMS_WINDOW_SECONDS = 0.05;
const DEFAULT_CONCURRENCY = 3;

export interface CloudChunk {
  text: string;
  timestamp: [number, number];
}

export interface CloudWord {
  text: string;
  start: number;
  end: number;
}

export interface CloudTranscript {
  text: string;
  chunks: CloudChunk[];
  words: CloudWord[];
}

interface ServerSegment {
  start: number;
  end: number;
  text: string;
  words?: Array<{ word: string; start: number; end: number }>;
}

export class CloudTranscriptionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "CloudTranscriptionError";
  }
}

/** 16-bit PCM WAV, base64 encoded (what /api/transcribe expects). */
export function encodeWavBase64(samples: Float32Array, sampleRate = CLOUD_SAMPLE_RATE): string {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * Sample ranges `[start, end)` of roughly `chunkSeconds` each, cut at the quietest
 * 50 ms window near each target boundary.
 */
export function planChunks(
  samples: Float32Array,
  sampleRate = CLOUD_SAMPLE_RATE,
  chunkSeconds = CLOUD_CHUNK_SECONDS,
): Array<[number, number]> {
  const total = samples.length;
  const target = Math.max(1, Math.round(chunkSeconds * sampleRate));
  if (total <= target * 1.25) return total ? [[0, total]] : [];
  const window = Math.max(1, Math.round(RMS_WINDOW_SECONDS * sampleRate));
  const search = Math.round(SPLIT_SEARCH_SECONDS * sampleRate);
  const ranges: Array<[number, number]> = [];
  let start = 0;
  while (total - start > target * 1.25) {
    const ideal = start + target;
    const from = Math.max(start + window, ideal - search);
    const to = Math.min(total - window, ideal + search);
    let best = ideal;
    let bestEnergy = Number.POSITIVE_INFINITY;
    for (let pos = from; pos <= to; pos += window) {
      let energy = 0;
      for (let i = pos; i < pos + window; i += 1) energy += samples[i] * samples[i];
      const center = pos + Math.floor(window / 2);
      // On equally quiet windows prefer the one closest to the target length.
      if (energy < bestEnergy || (energy === bestEnergy && Math.abs(center - ideal) < Math.abs(best - ideal))) {
        bestEnergy = energy;
        best = center;
      }
    }
    ranges.push([start, best]);
    start = best;
  }
  ranges.push([start, total]);
  return ranges;
}

export interface CloudTranscribeOptions {
  language?: string;
  /** Absolute URL of the endpoint (workers resolve relative URLs against the script). */
  endpoint: string;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

async function sendChunk(
  audio: string,
  options: CloudTranscribeOptions,
): Promise<ServerSegment[]> {
  const doFetch = options.fetchImpl ?? fetch;
  const url = new URL(options.endpoint);
  if (options.language && /^[a-z]{2,3}$/.test(options.language)) {
    url.searchParams.set("language", options.language);
  }
  let lastError: CloudTranscriptionError | null = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    options.signal?.throwIfAborted();
    let response: Response;
    try {
      response = await doFetch(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        credentials: "same-origin",
        body: audio,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      lastError = new CloudTranscriptionError("Sem conexão com o servidor de transcrição.", 0);
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
      continue;
    }
    let payload: { segments?: ServerSegment[]; error?: string; message?: string } = {};
    try {
      payload = (await response.json()) as typeof payload;
    } catch {
      payload = {};
    }
    if (response.ok) return Array.isArray(payload.segments) ? payload.segments : [];
    const error = new CloudTranscriptionError(
      payload.message ?? friendlyTranscriptionError(response.status),
      response.status,
      payload.error,
    );
    // Quota, access and bad-request errors will not get better by retrying.
    if (response.status < 500) throw error;
    lastError = error;
    await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  }
  throw lastError ?? new CloudTranscriptionError("A transcrição falhou.", 0);
}

export async function transcribeInCloud(
  samples: Float32Array,
  options: CloudTranscribeOptions,
): Promise<CloudTranscript> {
  const ranges = planChunks(samples);
  const results: ServerSegment[][] = new Array(ranges.length);
  let done = 0;
  let next = 0;
  options.onProgress?.(0.02);

  const worker = async () => {
    while (next < ranges.length) {
      const index = next;
      next += 1;
      const [from, to] = ranges[index];
      const audio = encodeWavBase64(samples.subarray(from, to));
      results[index] = await sendChunk(audio, options);
      done += 1;
      options.onProgress?.(done / ranges.length);
    }
  };
  const lanes = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, ranges.length));
  await Promise.all(Array.from({ length: lanes }, worker));

  const chunks: CloudChunk[] = [];
  const words: CloudWord[] = [];
  ranges.forEach(([from, to], index) => {
    const offset = from / CLOUD_SAMPLE_RATE;
    const limit = to / CLOUD_SAMPLE_RATE;
    for (const segment of results[index] ?? []) {
      const start = Math.min(limit, offset + Math.max(0, segment.start));
      const end = Math.min(limit, Math.max(start, offset + segment.end));
      if (!segment.text.trim()) continue;
      chunks.push({ text: ` ${segment.text.trim()}`, timestamp: [start, end] });
      for (const word of segment.words ?? []) {
        const ws = Math.min(limit, offset + Math.max(0, word.start));
        words.push({ text: word.word, start: ws, end: Math.min(limit, Math.max(ws, offset + word.end)) });
      }
    }
  });
  return { text: chunks.map((chunk) => chunk.text).join("").trim(), chunks, words };
}

/** Plain-language messages: she should learn what to do next, never an HTTP code. */
export function friendlyTranscriptionError(status: number): string {
  if (status === 401 || status === 403) return "Sua sessão expirou. Feche e abra o site de novo para entrar.";
  if (status === 413) return "Esse trecho de áudio ficou grande demais. Tente com um vídeo mais curto.";
  if (status === 429) return "A cota grátis de transcrição de hoje acabou. Tente de novo amanhã.";
  if (status === 404) return "O serviço de transcrição não respondeu. Atualize a página e tente de novo.";
  if (status >= 500) return "O serviço de transcrição está instável agora. Espere um minuto e tente de novo.";
  return "Não deu para transcrever o áudio. Tente de novo.";
}
