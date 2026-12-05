import { describe, expect, it } from "vitest";
import { getEdgeAutoScrollDelta } from "./edge-auto-scroll";

describe("timeline edge auto-scroll", () => {
  it("does nothing away from the edges", () => {
    expect(getEdgeAutoScrollDelta(500, 0, 1000, 300, 2000)).toBe(0);
  });

  it("scrolls right near the right edge and faster past it", () => {
    const inside = getEdgeAutoScrollDelta(990, 0, 1000, 300, 2000);
    const past = getEdgeAutoScrollDelta(1200, 0, 1000, 300, 2000);
    expect(inside).toBeGreaterThan(0);
    expect(past).toBeGreaterThan(inside);
    expect(past).toBe(26);
  });

  it("scrolls left near the left edge", () => {
    expect(getEdgeAutoScrollDelta(10, 0, 1000, 300, 2000)).toBeLessThan(0);
  });

  it("stops at either end of the timeline", () => {
    expect(getEdgeAutoScrollDelta(5, 0, 1000, 0, 2000)).toBe(0);
    expect(getEdgeAutoScrollDelta(995, 0, 1000, 2000, 2000)).toBe(0);
    expect(getEdgeAutoScrollDelta(1500, 0, 1000, 1995, 2000)).toBe(5);
    expect(getEdgeAutoScrollDelta(-500, 0, 1000, 4, 2000)).toBe(-4);
  });
});
