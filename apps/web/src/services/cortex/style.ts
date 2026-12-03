/**
 * Córtex: "o estilo dela" — the editing preferences the automatic edit follows.
 *
 * Saved in this browser (localStorage). Every field has a sensible default so the first
 * automatic edit already looks like a talking-head video for YouTube/Reels/TikTok.
 */
import type { CaptionAnimationStyle, SubtitleStyle } from "@openreel/core";

export type CortexPace = "calmo" | "normal" | "rapido";
export type CortexCaptionLook = "destaque" | "limpa" | "caixa";
/** How many animated phrases the AI places: only the strongest moments, never the whole video. */
export type CortexPhraseAmount = "poucas" | "algumas" | "muitas";

export interface CortexStyle {
  /** How tight the jump cuts are. */
  pace: CortexPace;
  /** Cut "éé", "ahn", "hum"… out of the video. */
  removeFillers: boolean;
  /** Ask the AI to drop false starts, repeated takes and mistakes. */
  removeBadTakes: boolean;
  captions: boolean;
  captionLook: CortexCaptionLook;
  /** Words on screen at once (2–6). */
  wordsPerCaption: number;
  captionColor: string;
  highlightColor: string;
  uppercase: boolean;
  zooms: boolean;
  /** Punch-in scale, 1.05–1.3. */
  zoomScale: number;
  /** "Frases animadas": big animated phrase cards on a few strong moments the AI picks. */
  phrases: boolean;
  phraseAmount: CortexPhraseAmount;
  /** Color of the script line, the underline and the sparkles. */
  phraseAccent: string;
  /** Free text: how she likes her videos. Sent to the AI with every automatic edit. */
  notes: string;
}

export const DEFAULT_CORTEX_STYLE: CortexStyle = {
  pace: "normal",
  removeFillers: true,
  removeBadTakes: true,
  captions: true,
  captionLook: "destaque",
  wordsPerCaption: 3,
  captionColor: "#ffffff",
  highlightColor: "#ffd60a",
  uppercase: false,
  zooms: true,
  zoomScale: 1.12,
  phrases: true,
  phraseAmount: "algumas",
  phraseAccent: "#ff9cc2",
  notes: "",
};

/**
 * Longest silence kept between words, how much breath is left at each cut, and how much is kept
 * after the last word before a cut (seconds). The tail is longer than the breath: a word fades
 * out instead of stopping, and the transcription marks its end early, so a short tail clipped the
 * last syllable and the cut felt like it came before she finished the sentence.
 */
export const PACE_SETTINGS: Record<CortexPace, { maxPause: number; breath: number; tail: number }> = {
  calmo: { maxPause: 0.8, breath: 0.25, tail: 0.3 },
  normal: { maxPause: 0.5, breath: 0.16, tail: 0.22 },
  rapido: { maxPause: 0.3, breath: 0.08, tail: 0.15 },
};

const STORAGE_KEY = "cortex-style";

const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

const color = (value: unknown, fallback: string): string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;

/** Accepts anything (old saves, hand edits) and returns a complete, valid style. */
export function normalizeStyle(raw: unknown): CortexStyle {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof CortexStyle, unknown>>;
  const d = DEFAULT_CORTEX_STYLE;
  const pick = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
    options.includes(v as T) ? (v as T) : fallback;
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  return {
    pace: pick(value.pace, ["calmo", "normal", "rapido"], d.pace),
    removeFillers: bool(value.removeFillers, d.removeFillers),
    removeBadTakes: bool(value.removeBadTakes, d.removeBadTakes),
    captions: bool(value.captions, d.captions),
    captionLook: pick(value.captionLook, ["destaque", "limpa", "caixa"], d.captionLook),
    wordsPerCaption: Math.round(clamp(value.wordsPerCaption, 2, 6, d.wordsPerCaption)),
    captionColor: color(value.captionColor, d.captionColor),
    highlightColor: color(value.highlightColor, d.highlightColor),
    uppercase: bool(value.uppercase, d.uppercase),
    zooms: bool(value.zooms, d.zooms),
    zoomScale: clamp(value.zoomScale, 1.05, 1.3, d.zoomScale),
    phrases: bool(value.phrases, d.phrases),
    phraseAmount: pick(value.phraseAmount, ["poucas", "algumas", "muitas"], d.phraseAmount),
    phraseAccent: color(value.phraseAccent, d.phraseAccent),
    notes: typeof value.notes === "string" ? value.notes.slice(0, 1200) : d.notes,
  };
}

export function loadStyle(): CortexStyle {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return normalizeStyle(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_CORTEX_STYLE };
  }
}

export function saveStyle(style: CortexStyle): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeStyle(style)));
    // Córtex sync: the same "Meu estilo" on every device (services/cortex/sync/cloud-sync.ts).
    localStorage.setItem("cortex-style-updated", String(Date.now()));
    window.dispatchEvent(new Event("cortex-style-saved"));
  } catch {
    // Storage blocked (private mode): the style simply lasts for this visit.
  }
}

/**
 * Caption sizes are canvas pixels of the project frame, so they scale with its width:
 * on a 1080-wide vertical frame "destaque" lands at ~76px, the size phone viewers read
 * at a glance (a fixed 36px was ~2% of the frame height and unreadable on TikTok).
 */
export function captionStyleFor(
  style: CortexStyle,
  frameWidth = 1080,
): { style: SubtitleStyle; animation: CaptionAnimationStyle } {
  const unit = Math.max(320, frameWidth) / 1080;
  const px = (value: number) => Math.round(value * unit);
  const base = {
    fontFamily: "Montserrat",
    color: style.captionColor,
    highlightColor: style.highlightColor,
    position: "center" as const,
  };
  switch (style.captionLook) {
    case "caixa":
      return {
        style: { ...base, fontSize: px(62), backgroundColor: "rgba(0, 0, 0, 0.72)", boxPaddingX: px(26), boxPaddingY: px(12), boxRadius: px(18) },
        animation: "word-highlight",
      };
    case "limpa":
      return {
        style: { ...base, fontSize: px(64), backgroundColor: "transparent", shadowColor: "rgba(0, 0, 0, 0.75)", shadowBlur: px(14), shadowOffsetY: px(4) },
        animation: "word-by-word",
      };
    default:
      return {
        style: { ...base, fontSize: px(76), backgroundColor: "transparent", strokeColor: "#000000", strokeWidth: px(10) },
        animation: "word-highlight",
      };
  }
}
