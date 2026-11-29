import type { PreviewFrameState } from "./latest-preview-frames";

/**
 * Córtex: what the paused preview is showing (busy, which time, fallback). It changes on every scrub
 * frame, so it lives outside React state: only the small status views subscribe to it, not the
 * whole Preview component.
 */
export interface FrameStatus {
  paused: PreviewFrameState;
  presentedTime: number | null;
  fallback: boolean;
}

export class FrameStatusStore {
  private state: FrameStatus = { paused: { busy: false, time: null, error: null }, presentedTime: null, fallback: false };
  private listeners = new Set<() => void>();
  get = (): FrameStatus => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  update(patch: Partial<FrameStatus>): void {
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof FrameStatus>) {
      if (this.state[key] !== patch[key]) { changed = true; break; }
    }
    if (!changed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

export function framePending(status: FrameStatus, playing: boolean, playhead: number): boolean {
  return !playing && !status.paused.error && (status.paused.busy
    || status.presentedTime === null || Math.abs(status.presentedTime - playhead) > 1e-7);
}

export function frameFailed(status: FrameStatus, playing: boolean, playhead: number): boolean {
  return !playing && (Boolean(status.paused.error)
    || (!status.paused.busy && status.fallback && status.presentedTime !== null
      && Math.abs(status.presentedTime - playhead) < 1e-7));
}
