/**
 * Córtex: pure planning for the automatic edit ("Editar vídeo completo").
 *
 * Input: the words of the recording (timeline seconds) and her style.
 * Output: what to cut (long pauses, filler words, bad takes the AI flagged), the captions to
 * add, and where to punch in. No browser APIs here, so everything is unit tested.
 */
import { PACE_SETTINGS, type CortexStyle } from "./style";

export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export interface Range {
  start: number;
  end: number;
}

export interface Segment extends Range {
  index: number;
  text: string;
  /** Word indices, end exclusive. */
  wordStart: number;
  wordEnd: number;
}

export interface AiDecisions {
  /** Inclusive segment index ranges to drop (bad takes, repeats, mistakes). */
  cuts: Array<{ from: number; to: number; reason: string }>;
  /** Segment indices worth a punch-in. */
  zooms: number[];
  title?: string;
}

export interface CaptionCue extends Range {
  text: string;
  words: Array<{ text: string; startTime: number; endTime: number }>;
}

const EPS = 1e-6;

/**
 * Words she says while thinking, not content. "é" alone and "tipo"/"né" are real Portuguese
 * words in most sentences, so only unambiguous hesitations are listed.
 */
const FILLER = /^(?:é{2,}|e{2,}h*|ah+n*|an+h+|hã+|hu+m+|hm+|uh+m*|um+|eh+)$/iu;

export function isFiller(word: string): boolean {
  return FILLER.test(word.toLowerCase().replace(/[^\p{L}]/gu, ""));
}

/** Sorted, merged, non-empty ranges. */
export function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = ranges
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end - r.start > 0.01)
    .map((r) => ({ start: Math.max(0, r.start), end: r.end }))
    .sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + EPS) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

export const totalDuration = (ranges: readonly Range[]): number =>
  mergeRanges(ranges).reduce((sum, r) => sum + r.end - r.start, 0);

/** Group words into sentence-like segments for the AI (break on punctuation or a 0.9 s pause). */
export function buildSegments(words: readonly TimedWord[], maxWords = 28): Segment[] {
  const segments: Segment[] = [];
  let first = 0;
  const close = (endExclusive: number) => {
    if (endExclusive <= first) return;
    const slice = words.slice(first, endExclusive);
    segments.push({
      index: segments.length,
      text: slice.map((w) => w.text).join(" ").replace(/\s+([,.!?;:])/g, "$1"),
      start: slice[0].start,
      end: slice[slice.length - 1].end,
      wordStart: first,
      wordEnd: endExclusive,
    });
    first = endExclusive;
  };
  for (let i = 0; i < words.length; i += 1) {
    const next = words[i + 1];
    const terminal = /[.!?…]["')\]”’]*$/.test(words[i].text);
    const pause = next ? next.start - words[i].end > 0.9 : false;
    if (!next || terminal || pause || i + 1 - first >= maxWords) close(i + 1);
  }
  return segments;
}

/** Pauses longer than the pace allows, leaving a little breath on each side. */
export function pauseCuts(words: readonly TimedWord[], style: CortexStyle, bounds?: Range): Range[] {
  const { maxPause, breath } = PACE_SETTINGS[style.pace];
  const cuts: Range[] = [];
  const half = breath / 2;
  if (bounds && words.length) {
    // Dead air before the first word and after the last one.
    if (words[0].start - bounds.start > maxPause) cuts.push({ start: bounds.start, end: words[0].start - half });
    const last = words[words.length - 1];
    if (bounds.end - last.end > maxPause) cuts.push({ start: last.end + half, end: bounds.end });
  }
  for (let i = 0; i + 1 < words.length; i += 1) {
    const gap = words[i + 1].start - words[i].end;
    if (gap > maxPause) cuts.push({ start: words[i].end + half, end: words[i + 1].start - half });
  }
  return cuts;
}

export function fillerCuts(words: readonly TimedWord[]): Range[] {
  return words.filter((w) => isFiller(w.text)).map((w) => ({ start: w.start, end: w.end }));
}

/** Segment ranges the AI asked to remove, as time ranges. */
export function decisionCuts(segments: readonly Segment[], decisions: AiDecisions): Range[] {
  const ranges: Range[] = [];
  for (const cut of decisions.cuts) {
    const from = segments[cut.from];
    const to = segments[cut.to];
    if (!from || !to || cut.to < cut.from) continue;
    ranges.push({ start: from.start, end: to.end });
  }
  return ranges;
}

/** Where a moment of the original recording lands after `cuts` have been rippled out. */
export function mapThroughCuts(time: number, cuts: readonly Range[]): number | null {
  let shift = 0;
  for (const cut of mergeRanges(cuts)) {
    if (time >= cut.end) shift += cut.end - cut.start;
    else if (time > cut.start) return null;
    else break;
  }
  return time - shift;
}

/** Caption cues of N words from the words that survive the cuts (filler words are dropped). */
export function buildCaptionCues(words: readonly TimedWord[], cuts: readonly Range[], style: CortexStyle): CaptionCue[] {
  const merged = mergeRanges(cuts);
  const kept = words.filter((w) => {
    if (style.removeFillers && isFiller(w.text)) return false;
    const mid = (w.start + w.end) / 2;
    return !merged.some((c) => mid > c.start && mid < c.end);
  });
  const cues: CaptionCue[] = [];
  let current: TimedWord[] = [];
  const flush = () => {
    if (!current.length) return;
    const text = current.map((w) => w.text).join(" ");
    cues.push({
      start: current[0].start,
      end: current[current.length - 1].end,
      text: style.uppercase ? text.toLocaleUpperCase("pt-BR") : text,
      words: current.map((w) => ({
        text: style.uppercase ? w.text.toLocaleUpperCase("pt-BR") : w.text,
        startTime: w.start,
        endTime: w.end,
      })),
    });
    current = [];
  };
  for (let i = 0; i < kept.length; i += 1) {
    const word = kept[i];
    const prev = current[current.length - 1];
    // A cut or a breath between words starts a new caption so text never lingers over a jump.
    const jumped = prev && merged.some((c) => c.start >= prev.end - EPS && c.end <= word.start + EPS);
    if (prev && (jumped || word.start - prev.end > 0.6)) flush();
    current.push(word);
    if (current.length >= style.wordsPerCaption || /[.!?…,]$/.test(word.text)) flush();
  }
  flush();
  return cues;
}

/** Punch-in windows (original recording time) for the segments the AI picked. */
export function zoomWindows(segments: readonly Segment[], decisions: AiDecisions, cuts: readonly Range[]): Range[] {
  const merged = mergeRanges(cuts);
  const out: Range[] = [];
  for (const index of [...new Set(decisions.zooms)].sort((a, b) => a - b)) {
    const segment = segments[index];
    if (!segment) continue;
    if (merged.some((c) => c.start <= segment.start + EPS && c.end >= segment.end - EPS)) continue;
    const last = out[out.length - 1];
    if (last && segment.start - last.end < 4) continue; // breathing room between punch-ins
    out.push({ start: segment.start, end: Math.min(segment.end, segment.start + 6) });
  }
  return out;
}

/** Never let the automatic edit remove most of the video because of a confused AI answer. */
export const MAX_AI_CUT_SHARE = 0.4;

export interface EditPlan {
  cuts: Range[];
  captions: CaptionCue[];
  zooms: Range[];
  removedSeconds: number;
  aiCutsIgnored: boolean;
  counts: { pauses: number; fillers: number; badTakes: number };
}

export function buildEditPlan(
  words: readonly TimedWord[],
  segments: readonly Segment[],
  decisions: AiDecisions,
  style: CortexStyle,
  bounds?: Range,
): EditPlan {
  const pauses = pauseCuts(words, style, bounds);
  const fillers = style.removeFillers ? fillerCuts(words) : [];
  let badTakes = style.removeBadTakes ? decisionCuts(segments, decisions) : [];
  const spoken = words.length ? words[words.length - 1].end - words[0].start : 0;
  const aiCutsIgnored = spoken > 0 && totalDuration(badTakes) > spoken * MAX_AI_CUT_SHARE;
  if (aiCutsIgnored) badTakes = [];
  const cuts = mergeRanges([...pauses, ...fillers, ...badTakes]);
  return {
    cuts,
    captions: style.captions ? buildCaptionCues(words, cuts, style) : [],
    zooms: style.zooms ? zoomWindows(segments, decisions, cuts) : [],
    removedSeconds: totalDuration(cuts),
    aiCutsIgnored,
    counts: { pauses: pauses.length, fillers: fillers.length, badTakes: badTakes.length },
  };
}

// ---------------------------------------------------------------------------------------------
// The AI request: one call with the whole transcript, JSON answer.

const mmss = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const s = (seconds - m * 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
};

export function buildAiMessages(segments: readonly Segment[], style: CortexStyle) {
  const system = [
    "Você é a editora de vídeo de uma criadora de conteúdo brasileira (YouTube, Instagram e TikTok).",
    "Você recebe a transcrição da gravação bruta, dividida em trechos numerados, e decide a edição.",
    "Responda APENAS com JSON no formato:",
    '{"cortes":[{"de":0,"ate":0,"motivo":"..."}],"zooms":[0],"titulo":"..."}',
    "Regras:",
    "- cortes: trechos que não devem ir ao ar. Remova começos falsos, frases repetidas porque ela errou",
    "  (quando ela repete uma frase, fique com a ÚLTIMA versão completa e corte as anteriores), erros,",
    "  pedidos de corte como 'corta isso' ou 'de novo', e conversa fora do conteúdo.",
    "- Nunca corte conteúdo bom só para encurtar. Se estiver em dúvida, NÃO corte.",
    "- 'de' e 'ate' são números de trecho (inclusive).",
    "- zooms: trechos de ênfase (frase de impacto, revelação, piada, pergunta forte). Cerca de um a cada 20 a 40 segundos.",
    "- titulo: um título curto e chamativo para o vídeo, em português.",
  ];
  if (style.notes.trim()) {
    system.push("Preferências dela (siga quando fizer sentido):", style.notes.trim());
  }
  const transcript = segments.map((s) => `[${s.index}] ${mmss(s.start)} ${s.text}`).join("\n");
  return [
    { role: "system" as const, content: system.join("\n") },
    { role: "user" as const, content: `Transcrição:\n${transcript}` },
  ];
}

/** Lenient parser: tolerates code fences, extra prose and English keys. */
export function parseAiDecisions(text: string, segmentCount: number): AiDecisions {
  const empty: AiDecisions = { cuts: [], zooms: [] };
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return empty;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return empty;
  }
  const valid = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) < segmentCount;
  const cutsRaw = Array.isArray(raw.cortes) ? raw.cortes : Array.isArray(raw.cuts) ? raw.cuts : [];
  const cuts = cutsRaw
    .map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>) : {}))
    .map((c) => {
      const from = c.de ?? c.from;
      const to = c.ate ?? c.até ?? c.to ?? from;
      const reason = c.motivo ?? c.reason;
      return { from, to, reason: typeof reason === "string" ? reason.slice(0, 120) : "" };
    })
    .filter((c): c is { from: number; to: number; reason: string } => valid(c.from) && valid(c.to) && c.to >= c.from);
  const zoomsRaw = Array.isArray(raw.zooms) ? raw.zooms : [];
  const zooms = zoomsRaw.filter(valid);
  const title = typeof (raw.titulo ?? raw.title) === "string" ? String(raw.titulo ?? raw.title).slice(0, 120) : undefined;
  return { cuts, zooms, ...(title ? { title } : {}) };
}
