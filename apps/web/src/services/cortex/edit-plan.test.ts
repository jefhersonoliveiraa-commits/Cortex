import { describe, expect, it } from "vitest";
import {
  buildAiMessages,
  buildCaptionCues,
  buildEditPlan,
  closeSlivers,
  buildSegments,
  isFiller,
  mapThroughCuts,
  mergeRanges,
  parseAiDecisions,
  pauseCuts,
  zoomWindows,
  type TimedWord,
} from "./edit-plan";
import { DEFAULT_CORTEX_STYLE, normalizeStyle } from "./style";

/** "texto" words, 0.3 s each with 0.05 s between, plus explicit gaps. */
function speak(text: string, startAt = 0, gapAfter: Record<number, number> = {}): TimedWord[] {
  let t = startAt;
  return text.split(" ").map((word, i) => {
    const w = { text: word, start: t, end: t + 0.3 };
    t = w.end + 0.05 + (gapAfter[i] ?? 0);
    return w;
  });
}

const style = DEFAULT_CORTEX_STYLE;

describe("filler words", () => {
  it("flags hesitations but keeps real words", () => {
    for (const word of ["éé", "ééé,", "ahn", "hum", "hmm", "Hãã"]) expect(isFiller(word)).toBe(true);
    for (const word of ["é", "tipo", "né", "então", "humano", "ah!"]) expect(isFiller(word)).toBe(word === "ah!");
    // "um" is the article: cutting it chopped her sentences in the middle.
    for (const word of ["um", "Um", "uma"]) expect(isFiller(word)).toBe(false);
    expect(isFiller("ummm")).toBe(true);
  });
});

describe("pauses", () => {
  it("cuts long silences and leaves a breath", () => {
    const words = speak("oi gente tudo bem", 0, { 1: 2 });
    const cuts = pauseCuts(words, style);
    expect(cuts).toHaveLength(1);
    expect(cuts[0].start).toBeCloseTo(words[1].end + 0.22, 5);
    expect(cuts[0].end).toBeCloseTo(words[2].start - 0.08, 5);
  });

  it("follows the pace", () => {
    const words = speak("um dois", 0, { 0: 0.4 });
    expect(pauseCuts(words, { ...style, pace: "rapido" })).toHaveLength(1);
    expect(pauseCuts(words, { ...style, pace: "calmo" })).toHaveLength(0);
  });

  it("removes dead air before the first and after the last word", () => {
    const words = speak("olá", 3);
    const cuts = pauseCuts(words, style, { start: 0, end: 10 });
    expect(cuts[0].start).toBe(0);
    expect(cuts.at(-1)?.end).toBe(10);
  });
});

describe("segments", () => {
  it("splits on punctuation and long pauses", () => {
    const words = speak("Oi gente. Hoje vou mostrar algo", 0, { 3: 1.5 });
    const segments = buildSegments(words);
    expect(segments.map((s) => s.text)).toEqual(["Oi gente.", "Hoje vou", "mostrar algo"]);
    expect(segments[1].wordStart).toBe(2);
  });
});

describe("cut mapping", () => {
  it("shifts later moments and drops removed ones", () => {
    const cuts = [{ start: 2, end: 3 }, { start: 5, end: 7 }];
    expect(mapThroughCuts(1, cuts)).toBe(1);
    expect(mapThroughCuts(4, cuts)).toBe(3);
    expect(mapThroughCuts(2.5, cuts)).toBeNull();
    expect(mapThroughCuts(8, cuts)).toBe(5);
  });

  it("merges overlapping ranges", () => {
    expect(mergeRanges([{ start: 3, end: 4 }, { start: 1, end: 2 }, { start: 1.5, end: 3.2 }])).toEqual([{ start: 1, end: 4 }]);
  });
});

describe("captions", () => {
  it("groups N words, skips fillers and cut words, and keeps word timings", () => {
    const words = speak("olá éé gente hoje vamos falar de café");
    const cues = buildCaptionCues(words, [{ start: words[3].start - 0.01, end: words[3].end + 0.01 }], style);
    expect(cues.map((c) => c.text)).toEqual(["olá gente", "vamos falar de", "café"]);
    expect(cues[1].words[0]).toEqual({ text: "vamos", startTime: words[4].start, endTime: words[4].end });
  });

  it("can shout in capitals", () => {
    const cues = buildCaptionCues(speak("olá você"), [], { ...style, uppercase: true });
    expect(cues[0].text).toBe("OLÁ VOCÊ");
  });
});

describe("AI answer", () => {
  it("accepts fenced JSON and Portuguese keys", () => {
    const text = '```json\n{"cortes":[{"de":1,"ate":2,"motivo":"repetiu"},{"de":9,"ate":9}],"zooms":[0,5,99],"titulo":"Café"}\n```';
    expect(parseAiDecisions(text, 6)).toEqual({ cuts: [{ from: 1, to: 2, reason: "repetiu" }], zooms: [0, 5], title: "Café" });
  });

  it("returns nothing for garbage", () => {
    expect(parseAiDecisions("desculpe, não consegui", 3)).toEqual({ cuts: [], zooms: [] });
  });

  it("sends her notes with the transcript", () => {
    const segments = buildSegments(speak("Oi gente."));
    const [system, user] = buildAiMessages(segments, { ...style, notes: "Gosto de cortes secos." });
    expect(system.content).toContain("Gosto de cortes secos.");
    expect(user.content).toContain("[0] 0:00.0 Oi gente.");
  });
});

describe("edit plan", () => {
  const words = speak("Oi gente. Oi gente, tudo bem? Hoje vou falar de café. Isso muda tudo!", 0, { 1: 1.2, 4: 1, 9: 1 });
  const segments = buildSegments(words);

  it("combines pauses, fillers and the AI's bad takes", () => {
    const plan = buildEditPlan(words, segments, { cuts: [{ from: 0, to: 0, reason: "começo falso" }], zooms: [3] }, style);
    expect(plan.counts.badTakes).toBe(1);
    expect(plan.cuts[0].start).toBe(segments[0].start);
    expect(plan.captions[0].text).not.toMatch(/^Oi gente\.$/);
    expect(plan.zooms).toHaveLength(1);
    expect(plan.removedSeconds).toBeGreaterThan(0);
  });

  it("ignores an AI answer that would delete most of the video", () => {
    const plan = buildEditPlan(words, segments, { cuts: [{ from: 0, to: segments.length - 1, reason: "" }], zooms: [] }, style);
    expect(plan.aiCutsIgnored).toBe(true);
    expect(plan.counts.badTakes).toBe(0);
  });

  it("keeps punch-ins apart and off removed text", () => {
    const zooms = zoomWindows(segments, { cuts: [], zooms: [3, 2, 0] }, [{ start: segments[0].start, end: segments[0].end }]);
    expect(zooms.every((z) => z.start >= segments[1].start)).toBe(true);
  });
});

describe("style", () => {
  it("repairs bad saved values", () => {
    const fixed = normalizeStyle({ pace: "turbo", wordsPerCaption: 40, zoomScale: 9, captionColor: "red", notes: 5 });
    expect(fixed.pace).toBe("normal");
    expect(fixed.wordsPerCaption).toBe(6);
    expect(fixed.zoomScale).toBe(1.3);
    expect(fixed.captionColor).toBe("#ffffff");
    expect(fixed.notes).toBe("");
  });
});

describe("closeSlivers", () => {
  it("joins two cuts that leave a tiny silent piece between them", () => {
    expect(closeSlivers([{ start: 1, end: 2 }, { start: 2.1, end: 3 }], [])).toEqual([{ start: 1, end: 3 }]);
  });
  it("keeps a short piece when a word is spoken in it", () => {
    const words = [{ start: 2.02, end: 2.09 }];
    expect(closeSlivers([{ start: 1, end: 2 }, { start: 2.1, end: 3 }], words)).toEqual([{ start: 1, end: 2 }, { start: 2.1, end: 3 }]);
  });
  it("keeps pieces of normal length", () => {
    expect(closeSlivers([{ start: 1, end: 2 }, { start: 2.5, end: 3 }], [])).toEqual([{ start: 1, end: 2 }, { start: 2.5, end: 3 }]);
  });
});
