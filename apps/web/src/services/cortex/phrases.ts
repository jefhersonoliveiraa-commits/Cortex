/**
 * Córtex: "Frases animadas" — the look of the big animated phrases the automatic edit places
 * on a few strong moments of the video.
 *
 * One phrase = one text clip + one decoration shape:
 *   - the text clip holds every line as styled runs (a short bold line, the key word huge and a
 *     handwritten line in her accent color) and pops in word by word, then fades out;
 *   - the decoration is a single filled path with a brush underline and three sparkles, so a
 *     phrase only needs one text track and one graphics track on her timeline.
 *
 * Geometry comes from the same rich-text layout the renderer uses, so the underline and the
 * sparkles land where the words are drawn. Pure apart from the injected text measurer.
 */
import {
  blockBounds,
  layoutRichText,
  lineStartX,
  type Keyframe,
  type RichLayout,
  type RunMeasurer,
  type ShapeClip,
  type TextAnimation,
  type TextClip,
  type TextRun,
  type TextRunStyle,
  type TextStyle,
} from "@openreel/core";
import type { PhraseWindow } from "./edit-plan";

export const PHRASE_FONT = "Montserrat";
export const PHRASE_SCRIPT_FONT = "Dancing Script";
/** Warm off-white: softer than pure white on skin tones, still bright on any background. */
export const PHRASE_INK = "#fff6ec";

/** Fonts (family, weight) a phrase needs loaded before it can be measured or drawn. */
export const PHRASE_FONTS: ReadonlyArray<readonly [string, number]> = [
  [PHRASE_FONT, 800],
  [PHRASE_FONT, 900],
  [PHRASE_SCRIPT_FONT, 700],
];

export interface PhraseFrame {
  width: number;
  height: number;
}

type LineKind = "lead" | "key" | "script";
interface PhraseLine {
  kind: LineKind;
  text: string;
}

/** Sizes in pixels of a 1080-line frame. */
const SIZE: Record<LineKind, number> = { lead: 72, key: 150, script: 84 };
/** The block never gets wider than this share of the frame. */
const MAX_WIDTH_SHARE = 0.84;

const unitOf = (frame: PhraseFrame) => Math.max(320, Math.min(frame.width, frame.height)) / 1080;

/** Where the block sits: on the chest in vertical videos, lower third in horizontal ones. */
export function phraseCenter(frame: PhraseFrame): { x: number; y: number } {
  return { x: 0.5, y: frame.height >= frame.width ? 0.64 : 0.66 };
}

/** Splits the headline around the key word(s): lead line(s) above and below, key line in the middle. */
export function phraseLines(phrase: Pick<PhraseWindow, "text" | "key" | "script">): PhraseLine[] {
  const text = phrase.text.trim();
  const lines: PhraseLine[] = [];
  const at = phrase.key ? text.toLocaleLowerCase("pt-BR").indexOf(phrase.key.toLocaleLowerCase("pt-BR")) : -1;
  if (at >= 0) {
    const before = text.slice(0, at).trim();
    const key = text.slice(at, at + phrase.key.length).trim();
    const after = text.slice(at + phrase.key.length).trim();
    if (before) lines.push({ kind: "lead", text: before });
    lines.push({ kind: "key", text: key });
    if (after) lines.push({ kind: "lead", text: after });
  } else {
    // No key word: short headlines are the key themselves, longer ones stay a bold line.
    lines.push({ kind: text.split(/\s+/).length <= 2 ? "key" : "lead", text });
  }
  if (phrase.script?.trim()) lines.push({ kind: "script", text: phrase.script.trim() });
  return lines;
}

function runStyle(kind: LineKind, size: number, accent: string): TextRunStyle {
  switch (kind) {
    case "key":
      return { fontSize: size, fontWeight: 900, letterSpacing: -Math.round(size * 0.025) };
    case "script":
      return { fontFamily: PHRASE_SCRIPT_FONT, fontWeight: 700, fontSize: size, color: accent };
    default:
      return { fontSize: size };
  }
}

export function phraseBaseStyle(frame: PhraseFrame): TextStyle {
  const u = unitOf(frame);
  return {
    fontFamily: PHRASE_FONT,
    fontSize: Math.round(SIZE.lead * u),
    fontWeight: 800,
    fontStyle: "normal",
    color: PHRASE_INK,
    textAlign: "center",
    verticalAlign: "middle",
    lineHeight: 1.04,
    letterSpacing: 0,
    // Deep plum shadow, tight enough to read as an edge: keeps cream text legible on white
    // walls and light clothes without a hard black outline.
    shadowColor: "rgba(66, 16, 42, 0.74)",
    shadowBlur: Math.round(14 * u),
    shadowOffsetX: 0,
    shadowOffsetY: Math.round(4 * u),
  };
}

function buildRuns(lines: readonly PhraseLine[], sizes: Record<LineKind, number>, accent: string): TextRun[] {
  return lines.map((line, i) => ({
    text: i < lines.length - 1 ? `${line.text}\n` : line.text,
    style: runStyle(line.kind, sizes[line.kind], accent),
  }));
}

/** Breaks a line that is too wide at the space closest to its middle. */
function balance(text: string): string {
  const words = text.split(" ");
  if (words.length < 2) return text;
  let best = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const diff = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  return `${words.slice(0, best).join(" ")}\n${words.slice(best).join(" ")}`;
}

export interface PhraseLayout {
  text: string;
  runs: TextRun[];
  style: TextStyle;
  layout: RichLayout;
  lines: PhraseLine[];
  sizes: Record<LineKind, number>;
}

/** Lays the phrase out and shrinks or breaks lines until the block fits the frame. */
export function layoutPhrase(
  phrase: Pick<PhraseWindow, "text" | "key" | "script">,
  frame: PhraseFrame,
  accent: string,
  measure: RunMeasurer,
): PhraseLayout {
  const u = unitOf(frame);
  const maxWidth = frame.width * MAX_WIDTH_SHARE;
  const style = phraseBaseStyle(frame);
  let lines = phraseLines(phrase);
  const sizes: Record<LineKind, number> = {
    lead: Math.round(SIZE.lead * u),
    key: Math.round(SIZE.key * u),
    script: Math.round(SIZE.script * u),
  };
  const widthOf = (line: PhraseLine) =>
    layoutRichText([{ text: line.text, style: runStyle(line.kind, sizes[line.kind], accent) }], style, measure).width;

  // Lead and script lines wrap onto two lines; the key word shrinks instead (it must stay whole).
  lines = lines.flatMap((line) => {
    if (line.kind === "key" || widthOf(line) <= maxWidth) return [line];
    return balance(line.text).split("\n").map((text) => ({ kind: line.kind, text }));
  });
  for (const line of lines) {
    const width = widthOf(line);
    if (width > maxWidth) sizes[line.kind] = Math.max(Math.round(sizes[line.kind] * 0.4), Math.floor(sizes[line.kind] * (maxWidth / width)));
  }
  // The key word stays the biggest thing on screen (shrink the lead line, never grow the key past the frame).
  if (sizes.lead * 1.35 > sizes.key) sizes.lead = Math.max(1, Math.round(sizes.key / 1.35));
  const runs = buildRuns(lines, sizes, accent);
  const text = runs.map((r) => r.text).join("");
  return { text, runs, style, layout: layoutRichText(runs, style, measure), lines, sizes };
}

// ---------------------------------------------------------------------------------------------
// Decoration: brush underline + sparkles, one filled path in block pixels.

const f = (n: number) => (Math.round(n * 10) / 10).toString();

/** Four-point sparkle with concave sides. */
export function sparklePath(cx: number, cy: number, r: number): string {
  const k = r * 0.14;
  return [
    `M${f(cx)} ${f(cy - r)}`,
    `Q${f(cx + k)} ${f(cy - k)} ${f(cx + r)} ${f(cy)}`,
    `Q${f(cx + k)} ${f(cy + k)} ${f(cx)} ${f(cy + r)}`,
    `Q${f(cx - k)} ${f(cy + k)} ${f(cx - r)} ${f(cy)}`,
    `Q${f(cx - k)} ${f(cy - k)} ${f(cx)} ${f(cy - r)}Z`,
  ].join(" ");
}

/** Tapered brush stroke from (x0, y0) to (x1, y1), thickest in the middle, bowing slightly up. */
export function brushPath(x0: number, y0: number, x1: number, y1: number, thickness: number): string {
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2 - thickness * 0.6;
  return [
    `M${f(x0)} ${f(y0)}`,
    `Q${f(mx)} ${f(my - thickness * 0.55)} ${f(x1)} ${f(y1)}`,
    `Q${f(mx)} ${f(my + thickness * 1.25)} ${f(x0 + thickness * 0.4)} ${f(y0 + thickness * 0.35)}Z`,
  ].join(" ");
}

export interface Decoration {
  pathData: string;
  /** Bounds of the path in block pixels (block center = 0,0). */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export function phraseDecoration(phrase: PhraseLayout, frame: PhraseFrame): Decoration {
  const { layout, style, lines } = phrase;
  const bounds = blockBounds(layout, style);
  const boxes = layout.lines.map((line, i) => {
    const left = lineStartX(line, style.textAlign);
    const top = bounds.top + line.top;
    return { kind: lines[i]?.kind ?? "lead", left, right: left + line.width, top, baseline: top + line.baseline, height: line.height };
  });
  const parts: string[] = [];
  const extents: Array<[number, number, number, number]> = [];
  const add = (path: string, minX: number, minY: number, maxX: number, maxY: number) => {
    parts.push(path);
    extents.push([minX, minY, maxX, maxY]);
  };

  // Underline the last line (the handwritten one when there is one), so it never crosses text.
  const target = boxes[boxes.length - 1];
  if (target) {
    const size = phrase.sizes[target.kind];
    const width = (target.right - target.left) * 0.9;
    const x0 = (target.left + target.right) / 2 - width / 2;
    const x1 = x0 + width;
    const y = target.baseline + size * (target.kind === "script" ? 0.26 : 0.14);
    const thickness = Math.max(4, size * 0.13);
    add(brushPath(x0, y + thickness * 0.4, x1, y - thickness * 0.5, thickness), x0, y - thickness * 1.6, x1, y + thickness * 1.2);
  }

  // Sparkles around the key word, kept inside the frame.
  const key = boxes.find((b) => b.kind === "key") ?? boxes[0];
  if (key) {
    const s = phrase.sizes[key.kind];
    const limit = frame.width / 2 - frame.width * 0.04;
    const sparkle = (cx: number, cy: number, r: number) => {
      const x = Math.max(-limit + r, Math.min(limit - r, cx));
      add(sparklePath(x, cy, r), x - r, cy - r, x + r, cy + r);
    };
    const capTop = key.baseline - s * 0.72;
    sparkle(key.right + s * 0.2, capTop + s * 0.08, s * 0.25);
    sparkle(key.right + s * 0.5, capTop - s * 0.2, s * 0.12);
    sparkle(key.left - s * 0.22, key.baseline - s * 0.18, s * 0.14);
  }

  const minX = Math.min(...extents.map((e) => e[0]));
  const minY = Math.min(...extents.map((e) => e[1]));
  const maxX = Math.max(...extents.map((e) => e[2]));
  const maxY = Math.max(...extents.map((e) => e[3]));
  return { pathData: parts.join(" "), bounds: { minX, minY, maxX, maxY } };
}

// ---------------------------------------------------------------------------------------------
// Clips.

const keyframe = (property: string, time: number, value: number, easing: Keyframe["easing"]): Keyframe => ({
  id: `cortex-kf-${crypto.randomUUID()}`,
  property,
  time: Math.max(0, time),
  value,
  easing,
});

/**
 * The block rises into place (fade + small lift + de-blur), then fades out. Per-word pops
 * scale each glyph around its own center, which reads as scattered letters on mixed-font
 * blocks, so the motion stays on the whole block and the sparkles add the accent.
 */
export function phraseAnimation(): TextAnimation {
  return {
    preset: "rise",
    params: { slideDistance: 34, blurAmount: 10, easing: "ease-out" },
    inDuration: 0.5,
    outDuration: 0.3,
    out: { preset: "fade", params: { fadeOpacity: { start: 0, end: 1 }, easing: "ease-out" } },
  };
}

export interface PhraseClips {
  text: TextClip;
  decoration: ShapeClip;
}

export function buildPhraseClips(options: {
  phrase: PhraseWindow;
  frame: PhraseFrame;
  accent: string;
  textTrackId: string;
  graphicsTrackId: string;
  measure: RunMeasurer;
}): PhraseClips {
  const { phrase, frame, accent } = options;
  const laid = layoutPhrase(phrase, frame, accent, options.measure);
  const center = phraseCenter(frame);
  const duration = Math.max(0.5, phrase.end - phrase.start);
  const id = crypto.randomUUID();
  const text: TextClip = {
    id: `cortex-frase-${id}`,
    trackId: options.textTrackId,
    startTime: phrase.start,
    duration,
    text: laid.text,
    runs: laid.runs,
    style: laid.style,
    transform: { position: center, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 },
    animation: phraseAnimation(),
    keyframes: [],
    metadata: { name: `Frase: ${phrase.text}`.slice(0, 80) },
  };

  const deco = phraseDecoration(laid, frame);
  const { minX, minY, maxX, maxY } = deco.bounds;
  const shapeSize = Math.min(frame.width, frame.height) * 0.15;
  const scale = Math.max(maxX - minX, maxY - minY) / shapeSize;
  const appear = Math.min(0.55, duration * 0.2);
  const settle = appear + 0.35;
  const fadeAt = Math.max(settle + 0.1, duration - 0.3);
  const keyframes: Keyframe[] = [
    keyframe("opacity", 0, 0, "ease-out"),
    keyframe("opacity", appear, 0, "ease-out"),
    keyframe("opacity", settle, 1, "ease-out"),
    keyframe("opacity", fadeAt, 1, "ease-out"),
    keyframe("opacity", duration, 0, "ease-out"),
  ];
  // Grow in, then breathe a little while the phrase is on screen (a twinkle, not a bounce).
  const breath = [appear, settle, (settle + fadeAt) / 2, fadeAt];
  const factors = [0.82, 1, 1.05, 1];
  for (const axis of ["scale.x", "scale.y"] as const) {
    breath.forEach((time, i) => keyframes.push(keyframe(axis, time, scale * factors[i], i === 0 ? "ease-out" : "ease-in-out")));
  }
  const decoration: ShapeClip = {
    id: `cortex-brilho-${id}`,
    trackId: options.graphicsTrackId,
    startTime: phrase.start,
    duration,
    type: "shape",
    shapeType: "path",
    pathData: deco.pathData,
    closed: true,
    style: {
      fill: { type: "solid", color: accent, opacity: 1 },
      stroke: { color: accent, width: 0, opacity: 0 },
      shadow: { color: "rgba(255, 255, 255, 0.55)", blur: Math.round(14 * unitOf(frame)), offsetX: 0, offsetY: 0 },
    },
    transform: {
      position: {
        x: center.x + (minX + maxX) / 2 / frame.width,
        y: center.y + (minY + maxY) / 2 / frame.height,
      },
      scale: { x: scale, y: scale },
      rotation: 0,
      anchor: { x: 0.5, y: 0.5 },
      opacity: 1,
    },
    keyframes,
    metadata: { name: "Brilhos da frase" },
  };
  return { text, decoration };
}
