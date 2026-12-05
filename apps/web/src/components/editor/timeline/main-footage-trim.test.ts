import { describe, expect, it } from "vitest";
import type { Project } from "@openreel/core";
import { isMainFootageClip } from "./useTimelineToolGesture";

const track = (id: string, name: string, type: string, clips: string[], locked = false) =>
  ({ id, name, type, locked, clips: clips.map((clipId) => ({ id: clipId })), transitions: [] });
const project = (tracks: unknown[]) => ({ timeline: { tracks } }) as unknown as Project;

describe("main footage trim (ripple on the Selection tool)", () => {
  it("ripples only clips on the Main/Principal track", () => {
    const p = project([
      track("b", "B-roll", "video", ["broll"]),
      track("m", "Principal", "video", ["a", "b2"]),
      track("d", "Dialogue", "audio", ["voice"]),
    ]);
    expect(isMainFootageClip(p, "a")).toBe(true);
    expect(isMainFootageClip(p, "broll")).toBe(false);
    expect(isMainFootageClip(p, "voice")).toBe(false);
  });

  it("falls back to the lowest picture track with clips", () => {
    const p = project([
      track("v2", "V2", "video", ["top"]),
      track("v1", "V1", "video", ["bottom"]),
      track("a1", "A1", "audio", ["music"]),
    ]);
    expect(isMainFootageClip(p, "bottom")).toBe(true);
    expect(isMainFootageClip(p, "top")).toBe(false);
  });

  it("leaves a locked track alone", () => {
    const p = project([track("m", "Main", "video", ["a"], true)]);
    expect(isMainFootageClip(p, "a")).toBe(false);
  });
});
