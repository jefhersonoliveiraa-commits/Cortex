/**
 * Córtex: POST /api/transcribe — speech to text on Cloudflare Workers AI (free daily quota).
 *
 * Body: one WAV chunk (16 kHz mono, ~1 minute), base64-encoded as plain text. The browser does
 * the base64 work so this function stays inside the free plan's tiny CPU budget.
 * Query: ?language=pt (optional; Whisper auto-detects when omitted).
 * Response: { text, segments: [{ start, end, text, words?: [{ word, start, end }] }] }
 *
 * The video never leaves the phone: the browser extracts the audio, splits it into short
 * chunks and sends them here one by one.
 */
import { checkAccess, corsHeaders, jsonResponse, type CortexEnv } from "../../functions-lib/cortex-access";

interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

interface Env extends CortexEnv {
  AI?: AiBinding;
}

interface Context {
  request: Request;
  env: Env;
}

const MODEL = "@cf/openai/whisper-large-v3-turbo";
/** 1 min of 16 kHz 16-bit mono WAV is ~1.9 MB (~2.6 MB as base64); leave headroom. */
const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const LANGUAGE = /^[a-z]{2,3}$/;

interface WhisperWord { word?: unknown; start?: unknown; end?: unknown }
interface WhisperSegment { start?: unknown; end?: unknown; text?: unknown; words?: unknown }

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function normalizeWhisperOutput(raw: unknown) {
  const out = (raw ?? {}) as { text?: unknown; segments?: unknown };
  const segments = (Array.isArray(out.segments) ? out.segments : [])
    .map((segment: WhisperSegment) => {
      const start = num(segment.start);
      const end = num(segment.end);
      const text = typeof segment.text === "string" ? segment.text.trim() : "";
      if (start === null || end === null || !text) return null;
      const words = (Array.isArray(segment.words) ? segment.words : [])
        .map((word: WhisperWord) => {
          const ws = num(word.start);
          const we = num(word.end);
          const w = typeof word.word === "string" ? word.word.trim() : "";
          return ws === null || we === null || !w ? null : { word: w, start: ws, end: we };
        })
        .filter((word): word is { word: string; start: number; end: number } => word !== null);
      return { start, end, text, ...(words.length ? { words } : {}) };
    })
    .filter((segment): segment is NonNullable<typeof segment> => segment !== null);
  return { text: typeof out.text === "string" ? out.text.trim() : "", segments };
}

export const onRequestOptions = ({ request }: Context): Response =>
  new Response(null, { status: 204, headers: corsHeaders(request) });

export const onRequestPost = async ({ request, env }: Context): Promise<Response> => {
  const denied = checkAccess(request, env);
  if (denied) return denied;
  if (!env.AI) {
    return jsonResponse(
      { error: "ai_binding_missing", message: "Workers AI não está ligado neste projeto (binding AI)." },
      500,
      request,
    );
  }

  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > MAX_AUDIO_BYTES) {
    return jsonResponse({ error: "audio_too_large" }, 413, request);
  }
  const audio = (await request.text()).trim();
  if (!audio) return jsonResponse({ error: "empty_audio" }, 400, request);
  if (audio.length > MAX_AUDIO_BYTES) {
    return jsonResponse({ error: "audio_too_large" }, 413, request);
  }
  if (!BASE64.test(audio)) return jsonResponse({ error: "invalid_audio" }, 400, request);

  const url = new URL(request.url);
  const language = url.searchParams.get("language")?.toLowerCase() ?? "";
  const prompt = url.searchParams.get("prompt")?.slice(0, 400) ?? "";

  try {
    const raw = await env.AI.run(MODEL, {
      audio,
      task: "transcribe",
      ...(LANGUAGE.test(language) ? { language } : {}),
      ...(prompt ? { initial_prompt: prompt } : {}),
      // Long talking-head recordings: avoid repeated-phrase loops across windows.
      condition_on_previous_text: false,
    });
    return jsonResponse(normalizeWhisperOutput(raw), 200, request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Workers AI answers 429-style errors when the free daily allocation is used up.
    const quota = /limit|quota|neuron|429/i.test(message);
    return jsonResponse(
      {
        error: quota ? "quota_exceeded" : "transcription_failed",
        message: quota
          ? "A cota gratuita diária de transcrição acabou. Ela volta às 21h (horário de Brasília)."
          : "A transcrição falhou no Cloudflare. Tente de novo.",
      },
      quota ? 429 : 502,
      request,
    );
  }
};
