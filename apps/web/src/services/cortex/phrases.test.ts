import { describe, expect, it } from "vitest";
import { parseShapeSvgPath, type RunMeasurer } from "@openreel/core";
import {
  buildAiMessages,
  buildSegments,
  captionsOutsidePhrases,
  parseAiDecisions,
  planPhrases,
  type TimedWord,
} from "./edit-plan";
import { buildPhraseClips, layoutPhrase, phraseLines } from "./phrases";
import { DEFAULT_CORTEX_STYLE } from "./style";

function speak(text: string, startAt = 0): TimedWord[] {
  let t = startAt;
  return text.split(" ").map((word) => {
    const w = { text: word, start: t, end: t + 0.3 };
    t = w.end + 0.05;
    return w;
  });
}

/** Monospace-ish measurer: every glyph is 0.6 em wide. */
const measure: RunMeasurer = (text, style) => ({
  width: text.length * style.fontSize * 0.6,
  ascent: style.fontSize * 0.8,
  descent: style.fontSize * 0.2,
});

describe("AI phrases", () => {
  it("asks for phrases only when she wants them", () => {
    const segments = buildSegments(speak("oi gente tudo bem."));
    const on = buildAiMessages(segments, DEFAULT_CORTEX_STYLE)[0].content;
    const off = buildAiMessages(segments, { ...DEFAULT_CORTEX_STYLE, phrases: false })[0].content;
    expect(on).toContain('"frases"');
    expect(on).toMatch(/nunca no vídeo todo/);
    expect(off).not.toContain('"frases"');
  });

  it("parses phrases leniently and drops bad ones", () => {
    const decisions = parseAiDecisions(
      JSON.stringify({
        cortes: [],
        zooms: [],
        frases: [
          { trecho: 1, frase: "  “As BBs querem tudo isso” ", destaque: "tudo isso", apoio: "e ainda acham que é só postar" },
          { trecho: 2, frase: "Constância", destaque: "outra coisa" },
          { trecho: 99, frase: "fora do vídeo" },
          { trecho: 3, frase: "" },
        ],
      }),
      5,
    );
    expect(decisions.phrases).toEqual([
      { segment: 1, text: "As BBs querem tudo isso", key: "tudo isso", script: "e ainda acham que é só postar" },
      { segment: 2, text: "Constância", key: "" },
    ]);
  });

  it("places phrases after the cuts, spaced out, and skips cut segments", () => {
    const words = [
      ...speak("primeira frase forte aqui.", 0),
      ...speak("isso foi cortado.", 3),
      ...speak("segunda frase muito boa.", 6),
      ...speak("terceira logo depois.", 8),
      ...speak("quarta bem mais tarde.", 30),
    ];
    const segments = buildSegments(words);
    const cuts = [{ start: segments[1].start, end: segments[1].end }];
    const cutLength = cuts[0].end - cuts[0].start;
    const phrases = planPhrases(
      words,
      segments,
      [0, 1, 2, 3, 4].map((segment) => ({ segment, text: `frase ${segment}`, key: "" })),
      cuts,
      "algumas",
    );
    expect(phrases.map((p) => p.text)).toEqual(["frase 0", "frase 4"]);
    expect(phrases[0].start).toBe(0);
    expect(phrases[0].end - phrases[0].start).toBeGreaterThanOrEqual(2.2);
    expect(phrases[0].end - phrases[0].start).toBeLessThanOrEqual(4.2);
    expect(phrases[1].start).toBeCloseTo(30 - cutLength, 5);
  });

  it("lets captions step aside while a phrase is on screen", () => {
    const cues = [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 4, end: 5 }];
    expect(captionsOutsidePhrases(cues, [{ start: 0.5, end: 3 }])).toEqual([{ start: 4, end: 5 }]);
  });
});

describe("phrase look", () => {
  it("splits the headline around the key word", () => {
    expect(phraseLines({ text: "As BBs querem tudo isso", key: "tudo isso", script: "e ainda acham" })).toEqual([
      { kind: "lead", text: "As BBs querem" },
      { kind: "key", text: "tudo isso" },
      { kind: "script", text: "e ainda acham" },
    ]);
    expect(phraseLines({ text: "Os 3 pilares mais importantes", key: "PILARES" })).toEqual([
      { kind: "lead", text: "Os 3" },
      { kind: "key", text: "pilares" },
      { kind: "lead", text: "mais importantes" },
    ]);
    expect(phraseLines({ text: "Constância", key: "" })).toEqual([{ kind: "key", text: "Constância" }]);
  });

  it("keeps the block inside the frame and the key word the biggest", () => {
    const frame = { width: 1080, height: 1920 };
    const laid = layoutPhrase(
      { text: "Ninguém te conta isso sobre crescer no Instagram", key: "Ninguém", script: "mas eu vou te contar agora mesmo" },
      frame,
      "#ff9cc2",
      measure,
    );
    expect(laid.layout.width).toBeLessThanOrEqual(frame.width * 0.84 + 1);
    expect(laid.sizes.key).toBeGreaterThan(laid.sizes.lead);
    expect(laid.text.split("\n").length).toBeGreaterThan(3);
  });

  it("builds one text clip and one decoration that land on the timeline window", () => {
    const frame = { width: 1080, height: 1920 };
    const { text, decoration } = buildPhraseClips({
      phrase: { start: 12, end: 15.5, text: "As BBs querem tudo isso", key: "tudo isso", script: "e ainda acham que é só postar" },
      frame,
      accent: "#c9a7ff",
      textTrackId: "text-track",
      graphicsTrackId: "graphics-track",
      measure,
    });
    expect(text).toMatchObject({ trackId: "text-track", startTime: 12, duration: 3.5 });
    expect(text.runs?.map((r) => r.text).join("")).toBe(text.text);
    expect(text.runs?.some((r) => r.style.color === "#c9a7ff")).toBe(true);
    expect(text.animation?.preset).toBe("rise");

    expect(decoration).toMatchObject({ trackId: "graphics-track", startTime: 12, duration: 3.5, shapeType: "path" });
    expect(decoration.style.fill.color).toBe("#c9a7ff");
    expect(parseShapeSvgPath(decoration.pathData ?? "").length).toBeGreaterThan(10);
    const { x, y } = decoration.transform.position;
    expect(x).toBeGreaterThan(0.2);
    expect(x).toBeLessThan(0.8);
    expect(y).toBeGreaterThan(0.4);
    expect(y).toBeLessThan(0.9);
    const opacity = decoration.keyframes.filter((k) => k.property === "opacity");
    expect(opacity[0].value).toBe(0);
    expect(opacity[opacity.length - 1]).toMatchObject({ time: 3.5, value: 0 });
  });
});
