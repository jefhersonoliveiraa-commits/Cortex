/**
 * Córtex: "Editar vídeo completo".
 *
 * 1. Read the speech audio of the main clip(s) on the phone (only audio, 16 kHz mono).
 * 2. Transcribe it on Cloudflare (free Whisper) in ~1 minute pieces.
 * 3. Ask the AI once, with the whole transcript, which takes to drop and where to punch in.
 * 4. Apply everything as ONE undo step: captions in her style, jump cuts (pauses, "éé"s, bad
 *    takes) rippled across every synced track, and zooms on the strong moments.
 *
 * She then reviews it on the timeline and asks for tweaks in the chat.
 */
import { executeTool } from "@openreel/agent";
import { planTranscriptCut } from "@openreel/core/captions/transcript-edit";
import { createCanvasMeasurer, type Clip, type MediaItem, type RunMeasurer, type Subtitle } from "@openreel/core";
import { useProjectStore } from "../../stores/project-store";
import { useAIConnectionStore, isAIConnectionReady } from "../../stores/ai-connection-store";
import { EditingSession } from "../agent/editing-session";
import { decodeSpeechSamples } from "./speech-audio";
import { libraryVideoIds, placeFootageOnTimeline } from "./place-footage";
import {
  buildAiMessages,
  buildEditPlan,
  buildSegments,
  mapThroughCuts,
  parseAiDecisions,
  planPhrases,
  captionsOutsidePhrases,
  type PhraseWindow,
  frameLevels,
  quietThreshold,
  LEVEL_STEP,
  type AiDecisions,
  type TimedWord,
} from "./edit-plan";
import { captionStyleFor, type CortexStyle } from "./style";
import { buildPhraseClips, PHRASE_FONTS } from "./phrases";
import { ensureFontFamily } from "../project-fonts";

export type AutoEditStage = "audio" | "transcricao" | "ia" | "montagem";

export interface AutoEditProgress {
  stage: AutoEditStage;
  /** 0..1 within the stage. */
  fraction: number;
  message: string;
}

export interface AutoEditReport {
  /** AI cuts she can listen to and bring back. */
  aiCuts: Array<{ index: number; seconds: number; text: string; reason: string; at: number }>;
  durationBefore: number;
  durationAfter: number;
  removedSeconds: number;
  pauses: number;
  fillers: number;
  badTakes: number;
  captions: number;
  zooms: number;
  /** "Frases animadas" placed on strong moments. */
  phrases: number;
  title?: string;
  /** Set when the AI step did not run or its answer was not used. */
  aiNote?: string;
}

interface SourceClip {
  clip: Clip;
  media: MediaItem;
}

export class AutoEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AutoEditError";
  }
}

function hasTimelineFootage(): boolean {
  return useProjectStore.getState().project.timeline.tracks.some((track) => track.clips.length > 0);
}

/** The clips with her speech: the first video track that has video clips, else the first audio track. */
export function findSpeechSources(): { trackId: string; sources: SourceClip[] } {
  const project = useProjectStore.getState().project;
  const media = new Map(project.mediaLibrary.items.map((item) => [item.id, item]));
  const collect = (type: "video" | "audio") => {
    for (const track of project.timeline.tracks) {
      if (track.type !== type || track.hidden) continue;
      const sources = track.clips
        .map((clip) => ({ clip, media: media.get(clip.mediaId) }))
        .filter((s): s is SourceClip => !!s.media && (s.media.type === "video" || s.media.type === "audio"))
        .sort((a, b) => a.clip.startTime - b.clip.startTime);
      if (sources.length) return { trackId: track.id, sources };
    }
    return null;
  };
  const found = collect("video") ?? collect("audio");
  if (!found) throw new AutoEditError("Importe o vídeo bruto primeiro (botão + ou Novo projeto).");
  return found;
}

// ---------------------------------------------------------------------------------------------
// Transcription through the existing Whisper web worker (cloud model).

interface WorkerWord {
  text: string;
  start: number;
  end: number;
}
interface WorkerChunk {
  text: string;
  timestamp: [number | null, number | null];
}

function transcribeSamples(
  samples: Float32Array,
  signal: AbortSignal | undefined,
  onProgress: (fraction: number) => void,
): Promise<{ words: WorkerWord[]; chunks: WorkerChunk[] }> {
  const worker = new Worker(new URL("../../workers/whisper-worker.ts", import.meta.url), { type: "module" });
  const requestId = crypto.randomUUID();
  return new Promise<{ words: WorkerWord[]; chunks: WorkerChunk[] }>((resolve, reject) => {
    const abort = () => reject(new DOMException("Cancelado", "AbortError"));
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    worker.addEventListener("error", () => reject(new Error("A transcrição parou. Tente de novo.")));
    worker.addEventListener("message", (event: MessageEvent<Record<string, unknown>>) => {
      if (event.data.requestId !== requestId) return;
      if (event.data.type === "transcription-progress") onProgress(Number(event.data.progress ?? 0));
      else if (event.data.type === "result") {
        resolve({
          words: (event.data.words as WorkerWord[] | undefined) ?? [],
          chunks: (event.data.chunks as WorkerChunk[] | undefined) ?? [],
        });
      } else if (event.data.type === "error") {
        reject(new Error(String(event.data.message ?? "A transcrição falhou.")));
      }
    });
    worker.postMessage({ requestId, type: "transcribe", audio: samples, model: "cloud", language: "pt" }, [samples.buffer]);
  }).finally(() => worker.terminate());
}

/** When Whisper returns segments without word timings, spread each segment over its words. */
export function wordsFromChunks(chunks: readonly WorkerChunk[]): WorkerWord[] {
  const words: WorkerWord[] = [];
  for (const chunk of chunks) {
    const [start, end] = chunk.timestamp;
    if (start === null || end === null || end <= start) continue;
    const tokens = chunk.text.trim().split(/\s+/).filter(Boolean);
    const letters = tokens.reduce((sum, t) => sum + t.length, 0) || 1;
    let t = start;
    for (const token of tokens) {
      const span = ((end - start) * token.length) / letters;
      words.push({ text: token, start: t, end: t + span });
      t += span;
    }
  }
  return words;
}

// ---------------------------------------------------------------------------------------------
// One AI call with the whole transcript.

async function askAi(messages: ReturnType<typeof buildAiMessages>, segmentCount: number, signal?: AbortSignal) {
  const connection = useAIConnectionStore.getState();
  if (!isAIConnectionReady(connection) || connection.provider === "anthropic") {
    return { decisions: { cuts: [], zooms: [] } as AiDecisions, note: "Sem IA conectada: cortei pausas e vícios de fala, sem analisar os takes." };
  }
  const baseUrl = connection.baseUrl.trim().replace(/\/+$/, "");
  const sameOrigin = (() => {
    try {
      return new URL(baseUrl).origin === window.location.origin;
    } catch {
      return false;
    }
  })();
  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      credentials: sameOrigin ? "same-origin" : "omit",
      headers: {
        "Content-Type": "application/json",
        ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: connection.model,
        messages,
        temperature: 0.2,
        response_format: { type: "json_object" },
      }),
      signal,
    });
    if (!response.ok) {
      return {
        decisions: { cuts: [], zooms: [] } as AiDecisions,
        note: response.status === 429
          ? "A cota gratuita da IA está no limite agora. Cortei pausas e vícios de fala; tente a análise de takes daqui a pouco."
          : "A IA não respondeu agora. Cortei as pausas e os vícios de fala mesmo assim.",
      };
    }
    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = payload.choices?.[0]?.message?.content ?? "";
    return { decisions: parseAiDecisions(text, segmentCount), note: undefined };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { decisions: { cuts: [], zooms: [] } as AiDecisions, note: "Não consegui falar com a IA. Cortei pausas e vícios de fala." };
  }
}

// ---------------------------------------------------------------------------------------------

export async function runAutoEdit(options: {
  style: CortexStyle;
  signal?: AbortSignal;
  onProgress?: (progress: AutoEditProgress) => void;
}): Promise<AutoEditReport> {
  const { style, signal } = options;
  const report = (stage: AutoEditStage, fraction: number, message: string) =>
    options.onProgress?.({ stage, fraction: Math.max(0, Math.min(1, fraction)), message });

  // Footage imported but never placed: put it on the timeline first.
  if (!hasTimelineFootage() && libraryVideoIds().length) await placeFootageOnTimeline(libraryVideoIds());
  const { trackId, sources } = findSpeechSources();
  const durationBefore = useProjectStore.getState().project.timeline.duration;

  // 1 + 2. Audio and transcription, clip by clip, mapped to timeline seconds.
  const words: TimedWord[] = [];
  const loudness: Loudness[] = [];
  for (let i = 0; i < sources.length; i += 1) {
    signal?.throwIfAborted();
    const { clip, media } = sources[i];
    const label = sources.length > 1 ? ` (clipe ${i + 1} de ${sources.length})` : "";
    const blob = media.blob ?? (media.fileHandle ? await media.fileHandle.getFile() : null);
    if (!blob) throw new AutoEditError(`Reconecte o arquivo "${media.name}" antes de editar.`);
    const speed = Math.max(clip.speed ?? 1, 0.01);
    const inPoint = Math.max(0, clip.inPoint ?? 0);
    const outPoint = clip.outPoint > inPoint ? clip.outPoint : inPoint + clip.duration * speed;
    report("audio", i / sources.length, `Lendo o áudio${label}…`);
    const samples = await decodeSpeechSamples(blob, {
      start: inPoint,
      end: outPoint,
      audioTrackIndex: clip.audioTrackIndex,
      signal,
      onProgress: (f) => report("audio", (i + f) / sources.length, `Lendo o áudio${label}…`),
    });
    const levels = frameLevels(samples);
    loudness.push({ start: clip.startTime, end: clip.startTime + clip.duration, speed, levels, threshold: quietThreshold(levels) });
    report("transcricao", i / sources.length, `Transcrevendo${label}…`);
    const result = await transcribeSamples(samples, signal, (f) =>
      report("transcricao", (i + f) / sources.length, `Transcrevendo${label}…`),
    );
    const sourceWords = result.words.length ? result.words : wordsFromChunks(result.chunks);
    const clipEnd = clip.startTime + clip.duration;
    for (const w of sourceWords) {
      const start = clip.startTime + w.start / speed;
      const end = Math.min(clipEnd, clip.startTime + w.end / speed);
      if (start < clipEnd && end > start && w.text.trim()) words.push({ text: w.text.trim(), start, end });
    }
  }
  if (!words.length) throw new AutoEditError("Não encontrei fala neste vídeo.");
  words.sort((a, b) => a.start - b.start);

  // 3. AI decisions.
  const segments = buildSegments(words);
  let decisions: AiDecisions = { cuts: [], zooms: [] };
  let aiNote: string | undefined;
  if (style.removeBadTakes || style.zooms || style.phrases) {
    report("ia", 0.1, "A IA está assistindo à sua fala…");
    const answer = await askAi(buildAiMessages(segments, style), segments.length, signal);
    decisions = answer.decisions;
    aiNote = answer.note;
    report("ia", 1, "Decisões prontas");
  }

  const first = sources[0].clip;
  const last = sources[sources.length - 1].clip;
  const context: AutoEditContext = {
    style, words, segments, decisions, aiNote, trackId, durationBefore,
    bounds: { start: first.startTime, end: last.startTime + last.duration },
    isQuiet: (time) => {
      const source = loudness.find((l) => time >= l.start && time < l.end);
      if (!source) return true;
      const level = source.levels[Math.floor(((time - source.start) * source.speed) / LEVEL_STEP)];
      return level === undefined || level < source.threshold;
    },
    keep: new Set<number>(),
  };
  return applyAutoEditPlan(context, report, signal);
}

interface Loudness { start: number; end: number; speed: number; levels: Float32Array; threshold: number }

/** Everything needed to rebuild the edit without transcribing or asking the AI again. */
interface AutoEditContext {
  style: CortexStyle;
  words: TimedWord[];
  segments: ReturnType<typeof buildSegments>;
  decisions: AiDecisions;
  aiNote?: string;
  trackId: string;
  durationBefore: number;
  bounds: { start: number; end: number };
  isQuiet: (time: number) => boolean;
  /** AI cuts she brought back. */
  keep: Set<number>;
}

let lastEdit: { context: AutoEditContext; topActionId: string | null } | null = null;

/**
 * Bring one AI cut back: undo the automatic edit and rebuild it without that cut (same
 * transcription and AI decisions, so it is quick). Only while the edit is still the last change.
 */
export async function restoreAiCut(index: number, onProgress?: (progress: AutoEditProgress) => void): Promise<AutoEditReport> {
  const edit = lastEdit;
  const store = useProjectStore.getState();
  if (!edit || store.actionHistory.peekUndo()?.action.id !== edit.topActionId) {
    throw new AutoEditError("Você mexeu no vídeo depois da edição automática. Use Desfazer até voltar e rode de novo.");
  }
  await store.undo();
  edit.context.keep.add(index);
  return applyAutoEditPlan(edit.context, (stage, fraction, message) => onProgress?.({ stage, fraction: Math.max(0, Math.min(1, fraction)), message }));
}

async function applyAutoEditPlan(
  context: AutoEditContext,
  report: (stage: AutoEditStage, fraction: number, message: string) => void,
  signal?: AbortSignal,
): Promise<AutoEditReport> {
  const { style, words, segments, decisions, trackId, durationBefore } = context;
  let aiNote = context.aiNote;
  const plan = buildEditPlan(words, segments, decisions, style, context.bounds, { isQuiet: context.isQuiet, keepAiCuts: context.keep });
  if (plan.aiCutsIgnored) aiNote = "A IA sugeriu cortar demais, então mantive só os cortes de pausas e vícios.";

  signal?.throwIfAborted();
  report("montagem", 0.1, "Montando a edição…");
  const store = useProjectStore.getState();
  store.beginHistoryGroup("Córtex: edição automática");
  const host = new EditingSession(signal);
  const handle = host.beginTransaction();
  try {
    report("montagem", 0.3, "Cortando pausas e takes…");
    if (plan.cuts.length) {
      const cut = planTranscriptCut(host.getProject(), plan.cuts, crypto.randomUUID(), "Córtex: cortes automáticos");
      const result = await host.applyAction({
        type: "timeline/toolEdit",
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        params: { edits: cut.edits, label: cut.label },
      });
      if (!result.success) throw new AutoEditError(result.error?.message ?? "Não consegui aplicar os cortes.");
    }
    report("montagem", 0.6, "Colocando os zooms…");
    let zooms = 0;
    for (const window of plan.zooms) {
      const start = mapThroughCuts(window.start, plan.cuts);
      const end = mapThroughCuts(window.end, plan.cuts);
      if (start === null || end === null || end - start < 0.8) continue;
      const track = host.getProject().timeline.tracks.find((t) => t.id === trackId);
      // After the jump cuts a sentence spans several clip pieces: punch in on each piece. The
      // first piece eases in and the last eases out; in between the cut itself hides the change.
      const pieces = (track?.clips ?? [])
        .filter((c) => c.startTime < end - 1e-3 && c.startTime + c.duration > start + 1e-3)
        .sort((a, b) => a.startTime - b.startTime);
      let ok = pieces.length > 0;
      for (let p = 0; p < pieces.length; p += 1) {
        const clip = pieces[p];
        const a = Math.max(0, start - clip.startTime);
        const b = Math.min(clip.duration, end - clip.startTime);
        if (b - a < 0.1) continue;
        const base = clip.transform?.scale ?? { x: 1, y: 1 };
        const ease = Math.min(0.25, (b - a) / 4);
        const firstPiece = p === 0;
        const lastPiece = p === pieces.length - 1;
        const frames: Array<[number, number, string]> = [
          [a, firstPiece ? 1 : style.zoomScale, firstPiece ? "ease-out" : "hold"],
          ...(firstPiece ? ([[a + ease, style.zoomScale, "ease-out"]] as Array<[number, number, string]>) : []),
          ...(lastPiece ? ([[b - ease, style.zoomScale, "ease-in-out"], [b, 1, "ease-in-out"]] as Array<[number, number, string]>) : []),
          ...(!lastPiece ? ([[b, style.zoomScale, "hold"]] as Array<[number, number, string]>) : []),
        ];
        for (const [time, factor, easing] of frames) {
          for (const axis of ["x", "y"] as const) {
            const res = await executeTool(
              "add_keyframe",
              { clipId: clip.id, property: `scale.${axis}`, time: Math.min(clip.duration, Math.max(0, time)), value: base[axis] * factor, easing },
              host,
            );
            ok &&= res.ok;
          }
        }
      }
      if (ok) zooms += 1;
    }
    await host.commitTransaction(handle, "Córtex: cortes e zooms");

    // Phrases go straight to the project (still inside this undo group): the editing session
    // keeps portable projects portable, and shapes are outside that format.
    let phrases: PhraseWindow[] = [];
    if (style.phrases && decisions.phrases?.length) {
      report("montagem", 0.75, "Colocando as frases animadas…");
      try {
        phrases = await addPhrases(context, plan.cuts);
      } catch (error) {
        if (signal?.aborted) throw error;
        aiNote = [aiNote, "Não consegui colocar as frases animadas desta vez; o resto da edição está pronto."].filter(Boolean).join(" ");
      }
    }

    report("montagem", 0.85, "Escrevendo as legendas…");
    let captions = 0;
    if (plan.captions.length) {
      const { style: captionStyle, animation } = captionStyleFor(style, useProjectStore.getState().project.settings.width);
      const shift = (t: number) => mapThroughCuts(t, plan.cuts);
      const added: Subtitle[] = [];
      // While a phrase is on screen the captions step aside (same spot, same words).
      const shifted = plan.captions.flatMap((cue) => {
        const start = shift(cue.start);
        const end = shift(cue.end);
        return start === null || end === null ? [] : [{ cue, start, end }];
      });
      const visible = new Set(captionsOutsidePhrases(shifted, phrases).map((s) => s.cue));
      for (const cue of plan.captions) {
        if (!visible.has(cue)) continue;
        const words = cue.words
          .map((w) => ({ text: w.text, startTime: shift(w.startTime), endTime: shift(w.endTime) }))
          .filter((w): w is { text: string; startTime: number; endTime: number } => w.startTime !== null && w.endTime !== null);
        if (!words.length) continue;
        const startTime = words[0].startTime;
        const endTime = Math.max(words[words.length - 1].endTime, startTime + 0.2);
        added.push({
          id: `cortex-${crypto.randomUUID()}`,
          text: cue.text,
          startTime,
          endTime,
          style: captionStyle,
          words,
          animationStyle: animation,
        });
      }
      const existing = useProjectStore.getState().project.timeline.subtitles ?? [];
      const result = await useProjectStore.getState().executeAction({
        type: "subtitle/setAll",
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        params: { subtitles: [...existing, ...added].sort((a, b) => a.startTime - b.startTime) },
      });
      if (!result.success) throw new AutoEditError(result.error?.message ?? "Não consegui adicionar as legendas.");
      captions = added.length;
    }
    // A project still called by its default name takes the AI's title, so drafts are told apart.
    const named = useProjectStore.getState().project.name;
    if (decisions.title && /^(?:Novo projeto|Projeto sem nome|Vídeo (?:vertical|horizontal|quadrado))$/.test(named)) {
      await useProjectStore.getState().renameProject(decisions.title.slice(0, 80)).catch(() => undefined);
    }
    report("montagem", 1, "Pronto!");
    lastEdit = { context, topActionId: null };
    queueMicrotask(() => { if (lastEdit?.context === context) lastEdit.topActionId = useProjectStore.getState().actionHistory.peekUndo()?.action.id ?? null; });
    return {
      aiCuts: plan.aiCuts.map(({ index, start, end, text, reason }) => ({ index, seconds: Math.max(0, end - start), text, reason, at: start })),
      durationBefore,
      durationAfter: useProjectStore.getState().project.timeline.duration,
      removedSeconds: plan.removedSeconds,
      pauses: plan.counts.pauses,
      fillers: plan.counts.fillers,
      badTakes: plan.counts.badTakes,
      captions,
      zooms,
      phrases: phrases.length,
      ...(decisions.title ? { title: decisions.title } : {}),
      ...(aiNote ? { aiNote } : {}),
    };
  } catch (error) {
    await host.rollbackTransaction();
    throw error;
  } finally {
    store.endHistoryGroup();
  }
}

// ---------------------------------------------------------------------------------------------
// "Frases animadas"

function phraseMeasurer(): RunMeasurer {
  const canvas: OffscreenCanvas | HTMLCanvasElement =
    typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(8, 8) : document.createElement("canvas");
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) throw new AutoEditError("Este navegador não consegue desenhar as frases.");
  return createCanvasMeasurer(ctx);
}

/**
 * Places the AI's phrases on two new tracks ("Frases animadas" above "Brilhos") inside the
 * edit's history group, so one Desfazer removes them with everything else.
 */
async function addPhrases(context: AutoEditContext, cuts: Parameters<typeof planPhrases>[3]): Promise<PhraseWindow[]> {
  const { style, words, segments, decisions } = context;
  const apply = (action: Parameters<ReturnType<typeof useProjectStore.getState>["executeAction"]>[0]) =>
    useProjectStore.getState().executeAction(action);
  const project = useProjectStore.getState().project;
  const windows = planPhrases(words, segments, decisions.phrases ?? [], cuts, style.phraseAmount, project.timeline.duration);
  if (!windows.length) return [];
  // The fonts must be ready before measuring, or the sparkles would hug a fallback font.
  const sample = windows.map((w) => `${w.text}${w.script ?? ""}`).join("");
  await Promise.all(PHRASE_FONTS.map(([family, weight]) => ensureFontFamily(family, weight, sample).catch(() => undefined)));
  const measure = phraseMeasurer();
  const graphicsTrackId = `track-${crypto.randomUUID()}`;
  const textTrackId = `track-${crypto.randomUUID()}`;
  for (const [trackId, trackType, name] of [
    [graphicsTrackId, "graphics", "Brilhos"],
    [textTrackId, "text", "Frases animadas"],
  ] as const) {
    const result = await apply({
      type: "track/add",
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      params: { trackId, trackType, position: 0, name },
    });
    if (!result.success) throw new AutoEditError(result.error?.message ?? "Não consegui criar a faixa das frases.");
  }
  const frame = { width: project.settings.width, height: project.settings.height };
  for (const phrase of windows) {
    const clips = buildPhraseClips({ phrase, frame, accent: style.phraseAccent, textTrackId, graphicsTrackId, measure });
    for (const action of [
      { type: "shape/create" as const, params: { clip: clips.decoration } },
      { type: "text/create" as const, params: { clip: clips.text } },
    ]) {
      const result = await apply({ ...action, id: crypto.randomUUID(), timestamp: Date.now() } as Parameters<typeof apply>[0]);
      if (!result.success) throw new AutoEditError(result.error?.message ?? "Não consegui colocar uma frase.");
    }
  }
  return windows;
}
