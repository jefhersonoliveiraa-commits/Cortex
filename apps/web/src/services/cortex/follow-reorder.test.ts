import { describe, expect, it } from "vitest";
import type { Subtitle } from "@openreel/core";
import { shiftAt, shiftSubtitles } from "./follow-reorder";

// Clip A (0–10 s) and clip B (10–14 s) swap: B now starts at 0, A at 4.
const swap = [
  { from: 0, to: 4, duration: 10 },
  { from: 10, to: 0, duration: 4 },
];

describe("Córtex: overlays follow reordered clips", () => {
  it("moves each time by the shift of the clip under it", () => {
    expect(shiftAt(2, swap)).toBe(4);
    expect(shiftAt(10, swap)).toBe(-10);
    expect(shiftAt(13.9, swap)).toBe(-10);
    expect(shiftAt(20, swap)).toBe(0);
  });

  it("moves captions and their words, keeping them in time order", () => {
    const subs: Subtitle[] = [
      { id: "a", text: "oi", startTime: 1, endTime: 2, words: [{ text: "oi", startTime: 1, endTime: 2 }] },
      { id: "b", text: "tchau", startTime: 11, endTime: 12 },
    ];
    const out = shiftSubtitles(subs, swap)!;
    expect(out.map((s) => [s.id, s.startTime, s.endTime])).toEqual([["b", 1, 2], ["a", 5, 6]]);
    expect(out[1].words).toEqual([{ text: "oi", startTime: 5, endTime: 6 }]);
    expect(shiftSubtitles(subs, [{ from: 0, to: 0, duration: 14 }])).toBeNull();
  });
});
