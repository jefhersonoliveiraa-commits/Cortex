import { describe, expect, it } from "vitest";
import { fitDockWidths } from "./EditorInterface";

describe("fitDockWidths", () => {
  it("keeps the saved widths when the window is wide", () => {
    expect(fitDockWidths(1600, 360, 300)).toEqual({ left: 360, right: 300 });
  });
  it("shrinks the side panels on a narrow window so the preview keeps room", () => {
    const fit = fitDockWidths(1100, 360, 300);
    expect(fit.left + fit.right).toBeLessThanOrEqual(1100 - 53 - 2 - 360);
  });
  it("never goes below a usable panel width", () => {
    expect(fitDockWidths(800, 360, 300)).toEqual({ left: 220, right: 220 });
  });
});
