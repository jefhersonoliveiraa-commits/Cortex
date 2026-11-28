import { describe, expect, it } from "vitest";
import { buildEditPlan, buildSegments, frameLevels, quietThreshold, refineWithAudio } from "./edit-plan";
import { DEFAULT_CORTEX_STYLE } from "./style";

describe("audio-checked pauses", () => {
  it("keeps untranscribed speech that sits inside a transcript gap", () => {
    // 0–3 s gap between words, but she laughs from 1.0 to 1.6 s (not transcribed).
    const loud = (t: number) => t >= 1.0 && t < 1.6;
    const cuts = refineWithAudio([{ start: 0, end: 3 }], (t) => !loud(t), DEFAULT_CORTEX_STYLE);
    expect(cuts.length).toBe(2);
    expect(cuts[0].end).toBeLessThanOrEqual(1.0);
    expect(cuts[1].start).toBeGreaterThanOrEqual(1.6);
  });

  it("drops a pause that is not quiet at all", () => {
    expect(refineWithAudio([{ start: 0, end: 2 }], () => false, DEFAULT_CORTEX_STYLE)).toEqual([]);
  });

  it("finds a threshold between the noise floor and speech", () => {
    const samples = new Float32Array(16000 * 2);
    for (let i = 0; i < samples.length; i += 1) samples[i] = i < 16000 ? 0.002 * Math.sin(i) : 0.3 * Math.sin(i / 7);
    const levels = frameLevels(samples);
    const threshold = quietThreshold(levels);
    expect(levels[10]).toBeLessThan(threshold);
    expect(levels[levels.length - 10]).toBeGreaterThan(threshold);
  });

  it("lists AI cuts for review and leaves out the ones she brought back", () => {
    const words = ["Oi", "gente,", "errei.", "Oi", "gente,", "hoje", "eu", "mostro", "tudo."].map((text, i) => ({ text, start: i * 0.4, end: i * 0.4 + 0.3 }));
    const segments = buildSegments(words);
    const decisions = { cuts: [{ from: 0, to: 0, reason: "começo falso" }], zooms: [] };
    const plan = buildEditPlan(words, segments, decisions, DEFAULT_CORTEX_STYLE);
    expect(plan.aiCuts).toHaveLength(1);
    expect(plan.aiCuts[0].text).toContain("errei");
    const kept = buildEditPlan(words, segments, decisions, DEFAULT_CORTEX_STYLE, undefined, { keepAiCuts: new Set([0]) });
    expect(kept.aiCuts).toHaveLength(0);
    expect(kept.counts.badTakes).toBe(0);
  });
});
