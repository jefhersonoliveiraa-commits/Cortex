/**
 * Córtex: pure planning for the automatic edit ("Editar vídeo completo").
 *
 * Input: the words of the recording (timeline seconds) and her style.
 * Output: what to cut (long pauses, filler words, bad takes the AI flagged), the captions to
 * add, and where to punch in. No browser APIs here, so everything is unit tested.
 */
import { PACE_SETTINGS, type CortexPhraseAmount, type CortexStyle } from "./style";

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
  /** "Frases animadas": a few strong moments that get a big animated phrase on screen. */
  phrases?: PhraseDecision[];
}

export interface PhraseDecision {
  /** Segment the phrase belongs to (it appears when she starts saying it). */
  segment: number;
  /** Short headline, 1–7 words, in her words. */
  text: string;
  /** The word(s) of `text` drawn big. Empty when the AI gave none that fits. */
  key: string;
  /** Optional handwritten line under the headline. */
  script?: string;
}

export interface CaptionCue extends Range {
  text: string;
  words: Array<{ text: string; startTime: number; endTime: number }>;
}

const EPS = 1e-6;

/**
 * Words she says while thinking, not content. "é" alone and "tipo"/"né" are real Portuguese
 * words in most sentences, so only unambiguous hesitations are listed. "um" alone is the article
 * ("um vídeo"), so cutting it chopped sentences in the middle: only a drawn-out "umm" is a filler.
 */
const FILLER = /^(?:é{2,}|e{2,}h*|ah+n*|an+h+|hã+|hu+m+|hm+|uh+m*|umm+|eh+)$/iu;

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

/** Kept pieces shorter than this between two cuts read as a flash on screen. */
export const MIN_KEPT_PIECE = 0.25;

/**
 * Córtex: two cuts a hair apart left a 0.05–0.2 s piece of video between them (a breath or a click
 * the audio check kept), which flashes on screen. Join the cuts when no word is spoken in between.
 */
export function closeSlivers(cuts: readonly Range[], words: readonly Pick<TimedWord, "start" | "end">[], minKept = MIN_KEPT_PIECE): Range[] {
  const out: Range[] = [];
  for (const cut of cuts) {
    const last = out[out.length - 1];
    const gap = last ? cut.start - last.end : Infinity;
    const spokenInGap = last && words.some((w) => w.end > last.end + EPS && w.start < cut.start - EPS);
    if (last && gap < minKept && !spokenInGap) last.end = Math.max(last.end, cut.end);
    else out.push({ ...cut });
  }
  return out;
}

export const totalDuration = (ranges: readonly Range[]): number =>
  mergeRanges(ranges).reduce((sum, r) => sum + r.end - r.start, 0);

/** Group words into sentence-like segments for the AI (break on punctuation or a 0.9 s pause). */
export function buildSegments(words: readonly TimedWord[], maxWords = 14): Segment[] {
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
    // Short phrases let the AI drop just the bad take, not a good sentence glued to it.
    const pause = next ? next.start - words[i].end > 0.45 : false;
    const clause = /[,;:]["')\]”’]*$/.test(words[i].text) && i + 1 - first >= 6;
    if (!next || terminal || pause || clause || i + 1 - first >= maxWords) close(i + 1);
  }
  return segments;
}

/** Pauses longer than the pace allows, leaving a little breath on each side. */
export function pauseCuts(words: readonly TimedWord[], style: CortexStyle, bounds?: Range): Range[] {
  const { maxPause, breath, tail } = PACE_SETTINGS[style.pace];
  const cuts: Range[] = [];
  const half = breath / 2;
  if (bounds && words.length) {
    // Dead air before the first word and after the last one.
    if (words[0].start - bounds.start > maxPause) cuts.push({ start: bounds.start, end: words[0].start - half });
    const last = words[words.length - 1];
    if (bounds.end - last.end > maxPause) cuts.push({ start: last.end + tail, end: bounds.end });
  }
  for (let i = 0; i + 1 < words.length; i += 1) {
    const gap = words[i + 1].start - words[i].end;
    if (gap > maxPause && gap - tail - half > 0.05) cuts.push({ start: words[i].end + tail, end: words[i + 1].start - half });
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

/** One AI cut she can review and bring back. */
export interface AiCutReview extends Range {
  /** Index in decisions.cuts. */
  index: number;
  text: string;
  reason: string;
}

export interface EditPlan {
  cuts: Range[];
  aiCuts: AiCutReview[];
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
  options: { isQuiet?: (time: number) => boolean; keepAiCuts?: ReadonlySet<number> } = {},
): EditPlan {
  const rawPauses = pauseCuts(words, style, bounds);
  // A "pause" is only a gap between transcribed words; laughs, mumbles or a word the
  // transcription missed live there too. With the audio at hand, cut only what is truly quiet.
  const pauses = options.isQuiet ? refineWithAudio(rawPauses, options.isQuiet, style) : rawPauses;
  const fillers = style.removeFillers ? fillerCuts(words) : [];
  const aiCuts: AiCutReview[] = style.removeBadTakes
    ? decisions.cuts.flatMap((cut, index) => {
        const from = segments[cut.from];
        const to = segments[cut.to];
        if (!from || !to || cut.to < cut.from || options.keepAiCuts?.has(index)) return [];
        const text = segments.slice(cut.from, cut.to + 1).map((seg) => seg.text).join(" ");
        return [{ index, start: from.start, end: to.end, text: text.slice(0, 160), reason: cut.reason }];
      })
    : [];
  let badTakes: Range[] = aiCuts.map(({ start, end }) => ({ start, end }));
  const spoken = words.length ? words[words.length - 1].end - words[0].start : 0;
  const aiCutsIgnored = spoken > 0 && totalDuration(badTakes) > spoken * MAX_AI_CUT_SHARE;
  if (aiCutsIgnored) badTakes = [];
  const cuts = closeSlivers(mergeRanges([...pauses, ...fillers, ...badTakes]), words);
  return {
    cuts,
    aiCuts: aiCutsIgnored ? [] : aiCuts,
    captions: style.captions ? buildCaptionCues(words, cuts, style) : [],
    zooms: style.zooms ? zoomWindows(segments, decisions, cuts) : [],
    removedSeconds: totalDuration(cuts),
    aiCutsIgnored,
    counts: { pauses: pauses.length, fillers: fillers.length, badTakes: badTakes.length },
  };
}

const LEVEL_STEP = 0.02;

/** Split each candidate pause into its truly quiet stretches (≥ 0.2 s), keeping a breath of margin. */
export function refineWithAudio(cuts: readonly Range[], isQuiet: (time: number) => boolean, style: CortexStyle): Range[] {
  const margin = Math.min(0.06, PACE_SETTINGS[style.pace].breath / 2);
  const out: Range[] = [];
  for (const cut of cuts) {
    let runStart: number | null = null;
    const close = (until: number, atCutEnd: boolean) => {
      if (runStart === null) return;
      const start = runStart === cut.start ? runStart : runStart + margin;
      const end = atCutEnd ? cut.end : until - margin;
      if (end - start >= 0.2) out.push({ start, end });
      runStart = null;
    };
    const steps = Math.max(1, Math.ceil((cut.end - cut.start) / LEVEL_STEP));
    for (let k = 0; k < steps; k += 1) {
      const t = cut.start + k * LEVEL_STEP;
      if (isQuiet(t)) { if (runStart === null) runStart = t; }
      else close(t, false);
    }
    close(cut.end, true);
  }
  return out;
}

/** dB level of each 20 ms frame of 16 kHz mono speech samples. */
export function frameLevels(samples: Float32Array, sampleRate = 16000): Float32Array {
  const size = Math.max(1, Math.round(sampleRate * LEVEL_STEP));
  const frames = new Float32Array(Math.ceil(samples.length / size));
  for (let f = 0; f < frames.length; f += 1) {
    let sum = 0;
    const end = Math.min(samples.length, (f + 1) * size);
    for (let i = f * size; i < end; i += 1) sum += samples[i] * samples[i];
    frames[f] = 10 * Math.log10(sum / Math.max(1, end - f * size) + 1e-10);
  }
  return frames;
}

/** Quiet = closer to the noise floor than to her speaking level (and at least 6 dB above the floor). */
export function quietThreshold(levels: Float32Array): number {
  if (!levels.length) return -60;
  const sorted = Array.from(levels).sort((a, b) => a - b);
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const floor = pick(0.1);
  const speech = pick(0.9);
  return Math.max(floor + 6, floor + (speech - floor) * 0.35);
}

export { LEVEL_STEP };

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
    "  e pedidos de corte como 'corta isso' ou 'de novo'.",
    "- Corte só o trecho exato do erro: se um trecho tem o erro e outro tem a versão boa, corte apenas o do erro.",
    "- Nunca corte conteúdo bom só para encurtar, nem comentários, risadas ou falas espontâneas: fazem parte do estilo dela.",
    "- Se estiver em dúvida, NÃO corte. Prefira cortar de menos.",
    "- 'de' e 'ate' são números de trecho (inclusive).",
    "- zooms: trechos de ênfase (frase de impacto, revelação, piada, pergunta forte). Cerca de um a cada 20 a 40 segundos.",
    "- titulo: um título curto e chamativo para o vídeo, em português.",
  ];
  if (style.phrases) {
    system[system.findIndex((line) => line.startsWith('{"cortes"'))] = '{"cortes":[{"de":0,"ate":0,"motivo":"..."}],"zooms":[0],"titulo":"...","frases":[{"trecho":0,"frase":"...","destaque":"...","apoio":"..."}]}';
    system.push(
      "- frases: 'frases animadas' que aparecem grandes na tela SÓ em alguns momentos fortes, nunca no vídeo todo.",
      `  Escolha os trechos que mais combinam: uma frase de impacto, a ideia principal, um número, uma lista, uma virada ou uma piada. ${PHRASE_RHYTHM[style.phraseAmount]}`,
      "  'trecho': número do trecho em que ela fala isso. 'frase': de 1 a 6 palavras, com as palavras dela, resumindo o que ela diz ali.",
      "  'destaque': a palavra ou as duas palavras mais fortes da frase (copiadas exatamente da frase), que vão aparecer enormes.",
      "  'apoio': opcional, uma linha curta (até 7 palavras) que completa a ideia, escrita como se fosse à mão. Deixe vazio se não precisar.",
      "  Não repita a mesma frase e não coloque duas frases em trechos vizinhos.",
    );
  }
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
  const phrasesRaw = Array.isArray(raw.frases) ? raw.frases : Array.isArray(raw.phrases) ? raw.phrases : null;
  const phrases = phrasesRaw ? parsePhrases(phrasesRaw, valid) : null;
  return { cuts, zooms, ...(title ? { title } : {}), ...(phrases ? { phrases } : {}) };
}

const cleanLine = (value: unknown, maxWords: number): string =>
  typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").split(" ").slice(0, maxWords).join(" ").slice(0, 70)
    : "";

function parsePhrases(items: unknown[], valid: (n: unknown) => n is number): PhraseDecision[] {
  const out: PhraseDecision[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const segment = p.trecho ?? p.segment;
    if (!valid(segment)) continue;
    const text = cleanLine(p.frase ?? p.text, 7);
    if (!text) continue;
    let key = cleanLine(p.destaque ?? p.key, 3);
    // The big word must be part of the headline; otherwise the layout would show it twice.
    if (key && !text.toLocaleLowerCase("pt-BR").includes(key.toLocaleLowerCase("pt-BR"))) key = "";
    const script = cleanLine(p.apoio ?? p.script, 8);
    out.push({ segment, text, key, ...(script ? { script } : {}) });
  }
  return out;
}

/** Guidance for the AI and the minimum gap the plan enforces between two phrases (seconds). */
const PHRASE_RHYTHM: Record<CortexPhraseAmount, string> = {
  poucas: "Coloque poucas: no máximo uma a cada 40 a 60 segundos de vídeo.",
  algumas: "Coloque uma a cada 20 a 35 segundos de vídeo, só onde encaixar bem.",
  muitas: "Pode colocar com frequência: uma a cada 10 a 20 segundos de vídeo, sempre em momentos fortes.",
};
export const PHRASE_MIN_GAP: Record<CortexPhraseAmount, number> = { poucas: 30, algumas: 14, muitas: 7 };

/** A phrase placed on the edited timeline. */
export interface PhraseWindow extends Range {
  text: string;
  key: string;
  script?: string;
}

/** How long a phrase stays on screen: while she says it, at least 2.2 s and at most 4.2 s. */
export const PHRASE_MIN_SECONDS = 2.2;
export const PHRASE_MAX_SECONDS = 4.2;

/**
 * Where each AI phrase lands after the cuts: from the first kept word of its segment until a
 * moment after she finishes the sentence. Phrases on cut segments are dropped, and phrases too
 * close to the previous one are skipped so the video never turns into a wall of text.
 */
export function planPhrases(
  words: readonly TimedWord[],
  segments: readonly Segment[],
  phrases: readonly PhraseDecision[],
  cuts: readonly Range[],
  amount: CortexPhraseAmount,
  timelineEnd = Infinity,
): PhraseWindow[] {
  const minGap = PHRASE_MIN_GAP[amount];
  const merged = mergeRanges(cuts);
  const seen = new Set<string>();
  const out: PhraseWindow[] = [];
  const ordered = [...phrases].sort((a, b) => a.segment - b.segment);
  for (const phrase of ordered) {
    const segment = segments[phrase.segment];
    if (!segment) continue;
    const textKey = phrase.text.toLocaleLowerCase("pt-BR");
    if (seen.has(textKey)) continue;
    const kept = words
      .slice(segment.wordStart, segment.wordEnd)
      .filter((w) => !isFiller(w.text) && !merged.some((c) => (w.start + w.end) / 2 > c.start && (w.start + w.end) / 2 < c.end));
    if (!kept.length) continue;
    const start = mapThroughCuts(kept[0].start, merged);
    const spokenEnd = mapThroughCuts(kept[kept.length - 1].end, merged);
    if (start === null || spokenEnd === null) continue;
    const previous = out[out.length - 1];
    if (previous && (start < previous.end + 0.4 || start - previous.start < minGap)) continue;
    const end = Math.min(
      timelineEnd,
      start + PHRASE_MAX_SECONDS,
      Math.max(start + PHRASE_MIN_SECONDS, spokenEnd + 0.6),
    );
    if (end - start < 1.2) continue;
    seen.add(textKey);
    out.push({ start, end, text: phrase.text, key: phrase.key, ...(phrase.script ? { script: phrase.script } : {}) });
  }
  return out;
}

/** Captions step aside while a phrase is on screen (both would fight for the same spot). */
export function captionsOutsidePhrases<T extends Range>(captions: readonly T[], phrases: readonly Range[]): T[] {
  return captions.filter((cue) => !phrases.some((p) => cue.start < p.end && cue.end > p.start));
}
