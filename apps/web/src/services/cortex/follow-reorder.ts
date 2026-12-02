/**
 * Córtex: when she reorders clips on the phone's magnetic video track, the captions, the animated
 * phrases and their sparkles were left at their old times, so they ended up over the wrong footage.
 * This moves every timed overlay that sat over a moved clip by the same amount as that clip.
 */
import type { Subtitle } from "@openreel/core";
import { useProjectStore } from "../../stores/project-store";

export interface ClipShift {
  /** Where the clip started before the reorder. */
  from: number;
  /** Where it starts now. */
  to: number;
  duration: number;
}

/** How far an overlay starting at `time` must move: the shift of the clip it sat over, if any. */
export function shiftAt(time: number, shifts: ClipShift[]): number {
  // A tiny tolerance so an overlay that starts exactly on a cut follows the clip after the cut.
  const hit = shifts.find((s) => time >= s.from - 1e-3 && time < s.from + s.duration - 1e-3);
  return hit ? hit.to - hit.from : 0;
}

export function shiftSubtitles(subtitles: readonly Subtitle[], shifts: ClipShift[]): Subtitle[] | null {
  let changed = false;
  const next = subtitles.map((subtitle) => {
    const delta = shiftAt(subtitle.startTime, shifts);
    if (!delta) return subtitle;
    changed = true;
    return {
      ...subtitle,
      startTime: subtitle.startTime + delta,
      endTime: subtitle.endTime + delta,
      ...(subtitle.words ? { words: subtitle.words.map((w) => ({ ...w, startTime: w.startTime + delta, endTime: w.endTime + delta })) } : {}),
    };
  });
  return changed ? next.sort((a, b) => a.startTime - b.startTime) : null;
}

/** Applies the shifts to captions, text overlays and shapes; meant to run inside the drag's history group. */
export async function followClipReorder(shifts: ClipShift[]): Promise<void> {
  const moved = shifts.filter((s) => Math.abs(s.to - s.from) > 1e-6);
  if (!moved.length) return;
  const store = useProjectStore.getState();
  const project = store.project;
  const stamp = () => ({ id: crypto.randomUUID(), timestamp: Date.now() });
  const subtitles = shiftSubtitles(project.timeline.subtitles ?? [], moved);
  if (subtitles) await store.executeAction({ type: "subtitle/setAll", ...stamp(), params: { subtitles } });
  for (const clip of project.textClips ?? []) {
    const delta = shiftAt(clip.startTime, moved);
    if (delta) await store.executeAction({ type: "text/update", ...stamp(), params: { clipId: clip.id, updates: { startTime: clip.startTime + delta } } });
  }
  for (const clip of project.shapeClips ?? []) {
    const delta = shiftAt(clip.startTime, moved);
    if (delta) await store.executeAction({ type: "shape/update", ...stamp(), params: { clipId: clip.id, updates: { startTime: clip.startTime + delta } } });
  }
}
