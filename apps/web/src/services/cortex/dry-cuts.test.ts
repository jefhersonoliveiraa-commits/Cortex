import { describe, expect, it } from "vitest";
import type { Project } from "@openreel/core";
import { DRY_STEP, findDryCuts, loudnessFromSamples, restoreDryCuts, speechThreshold, type SourceLoudness } from "./dry-cuts";

/** 30 s of source audio, loud (her voice) inside the given source-second ranges. */
function voice(ranges: Array<[number, number]>): SourceLoudness {
  const levels = new Float32Array(Math.round(30 / DRY_STEP)).fill(-60);
  for (const [from, to] of ranges) for (let i = Math.round(from / DRY_STEP); i < Math.round(to / DRY_STEP); i += 1) levels[i] = -20;
  return { levels, threshold: speechThreshold(levels) };
}

let n = 0;
const clip = (startTime: number, inPoint: number, outPoint: number, extra: Record<string, unknown> = {}) => ({
  id: `c${n++}`, mediaId: "m1", trackId: "t1", startTime, duration: outPoint - inPoint, inPoint, outPoint,
  effects: [], audioEffects: [], transform: {}, volume: 1, ...extra,
});

function project(clips: ReturnType<typeof clip>[], extra: Partial<Record<string, unknown>> = {}): Project {
  return {
    id: "p", name: "p",
    mediaLibrary: { items: [] },
    textClips: [], shapeClips: [],
    timeline: {
      tracks: [{ id: "t1", type: "video", name: "Main", clips, transitions: [], locked: false, hidden: false, muted: false, solo: false }],
      subtitles: [], markers: [], duration: clips.reduce((end, c) => Math.max(end, c.startTime + c.duration), 0),
    },
    ...extra,
  } as unknown as Project;
}

describe("dry cuts", () => {
  it("gives back a tiny piece cut out of a sentence that never stopped", () => {
    const a = clip(0, 2, 5);
    const b = clip(3, 5.1, 8);
    const c = clip(5.9, 12, 14);
    const sound = new Map([["m1", voice([[2, 8], [12, 14]])]]);
    const fixes = findDryCuts(project([a, b, c]), sound);
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toMatchObject({ clipAId: a.id, kind: "picote" });
    expect(fixes[0].extendA).toBeCloseTo(0.1, 5);

    const text = { id: "x", trackId: "tt", startTime: 4, duration: 1 };
    const before = project([a, b, c], {
      textClips: [text, { id: "y", trackId: "tt", startTime: 1, duration: 1 }],
    });
    (before.timeline as { subtitles: unknown[] }).subtitles = [
      { id: "s", text: "oi gente", startTime: 2.5, endTime: 3.5, words: [{ text: "oi", startTime: 2.5, endTime: 2.9 }, { text: "gente", startTime: 3.1, endTime: 3.5 }] },
    ];
    const after = restoreDryCuts(before, fixes);
    const [a2, b2, c2] = after.timeline.tracks[0].clips;
    expect(a2.outPoint).toBeCloseTo(5.1, 5);
    expect(a2.duration).toBeCloseTo(3.1, 5);
    expect(b2.startTime).toBeCloseTo(3.1, 5);
    expect(b2.inPoint).toBe(5.1);
    expect(c2.startTime).toBeCloseTo(6, 5);
    expect(after.textClips![0].startTime).toBeCloseTo(4.1, 5);
    expect(after.textClips![1].startTime).toBe(1);
    // A caption across the cut keeps its start and stretches with the restored audio.
    const cue = after.timeline.subtitles[0];
    expect(cue.startTime).toBe(2.5);
    expect(cue.endTime).toBeCloseTo(3.6, 5);
    expect(cue.words?.[0].startTime).toBe(2.5);
    expect(cue.words?.[1].startTime).toBeCloseTo(3.2, 5);
    expect(after.timeline.duration).toBeCloseTo(before.timeline.duration + 0.1, 5);
    // Back to back, no overlap, nothing moved in the source.
    expect(a2.startTime + a2.duration).toBeCloseTo(b2.startTime, 5);
    expect(b2.startTime + b2.duration).toBeCloseTo(c2.startTime, 5);
  });

  it("leaves clean cuts alone", () => {
    const a = clip(0, 2, 5);
    const b = clip(3, 6, 8);
    expect(findDryCuts(project([a, b]), new Map([["m1", voice([[2, 4.8], [6.2, 8]])]]))).toEqual([]);
  });

  it("moves a cut that lands on the end of the last word to after it", () => {
    const a = clip(0, 2, 5);
    const b = clip(3, 7, 9);
    // Her word goes on until 5.2 s; the next sentence starts cleanly at 7.2 s.
    const fixes = findDryCuts(project([a, b]), new Map([["m1", voice([[2, 5.2], [7.2, 9]])]]));
    expect(fixes).toHaveLength(1);
    expect(fixes[0].kind).toBe("fim");
    expect(fixes[0].extendA).toBeCloseTo(0.26, 2);
    expect(fixes[0].extendB).toBe(0);
  });

  it("gives back the start of a word the cut chopped", () => {
    const a = clip(0, 2, 5);
    const b = clip(3, 7, 9);
    const fixes = findDryCuts(project([a, b]), new Map([["m1", voice([[2, 4.8], [6.85, 9]])]]));
    expect(fixes[0]).toMatchObject({ kind: "inicio", extendA: 0 });
    expect(fixes[0].extendB).toBeCloseTo(0.19, 2);
    const after = restoreDryCuts(project([a, b]), fixes);
    expect(after.timeline.tracks[0].clips[1]).toMatchObject({ startTime: 3 });
    expect(after.timeline.tracks[0].clips[1].inPoint).toBeCloseTo(6.81, 2);
  });

  it("does not bring back a take that kept going (it was cut on purpose)", () => {
    const a = clip(0, 2, 5);
    const b = clip(3, 9, 11);
    expect(findDryCuts(project([a, b]), new Map([["m1", voice([[2, 8], [9.2, 11]])]]))).toEqual([]);
  });

  it("skips locked tracks and sped-up clips", () => {
    const a = clip(0, 2, 5);
    const b = clip(3, 5.1, 8);
    const sound = new Map([["m1", voice([[2, 8]])]]);
    const locked = project([a, b]);
    (locked.timeline.tracks[0] as { locked: boolean }).locked = true;
    expect(findDryCuts(locked, sound)).toEqual([]);
    expect(findDryCuts(project([clip(0, 2, 5, { speed: 2 }), clip(1.5, 5.1, 8, { speed: 2 })]), sound)).toEqual([]);
  });

  it("measures 10 ms frames from samples", () => {
    const samples = new Float32Array(16_000).fill(0.0005);
    samples.fill(0.3, 8000);
    const result = loudnessFromSamples(samples);
    expect(result.levels).toHaveLength(100);
    expect(result.levels[10]).toBeLessThan(result.threshold);
    expect(result.levels[90]).toBeGreaterThanOrEqual(result.threshold);
  });
});
