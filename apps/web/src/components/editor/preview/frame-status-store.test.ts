import { describe, expect, it, vi } from "vitest";
import { FrameStatusStore, frameFailed, framePending } from "./frame-status-store";

describe("FrameStatusStore", () => {
  it("notifies only when something changed", () => {
    const store = new FrameStatusStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.update({ presentedTime: 1, fallback: false });
    store.update({ presentedTime: 1, fallback: false });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("is pending until the frame at the playhead is on screen", () => {
    const store = new FrameStatusStore();
    expect(framePending(store.get(), false, 2)).toBe(true);
    store.update({ presentedTime: 2 });
    expect(framePending(store.get(), false, 2)).toBe(false);
    expect(framePending(store.get(), false, 3)).toBe(true);
    expect(framePending(store.get(), true, 3)).toBe(false);
  });

  it("fails when the frame shown at the playhead is a fallback", () => {
    const store = new FrameStatusStore();
    store.update({ presentedTime: 4, fallback: true });
    expect(frameFailed(store.get(), false, 4)).toBe(true);
    expect(frameFailed(store.get(), true, 4)).toBe(false);
  });
});
