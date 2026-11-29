import { useEffect, useRef } from "react";
import { ScrubGrainThrottle, type AudioClipSchedule } from "@openreel/core";
import { useScrubAudioStore } from "../stores/scrub-audio-store";
import { useTimelineStore } from "../stores/timeline-store";

export interface ScrubAudioTarget {
  playScrubGrains(schedules: readonly AudioClipSchedule[], time: number): number;
  stopScrubGrains(): void;
  resume(): Promise<void>;
}

interface Options {
  /** True while the playhead is being dragged (and nothing is playing). */
  scrubbing: boolean;
  /** Omit to follow the timeline store directly (no re-render of the caller per scrub frame). */
  position?: number | null;
  /** The clips (with decoded audio) around `time`, as the playback scheduler builds them. */
  getSchedules: (time: number) => AudioClipSchedule[];
  getGraph: () => ScrubAudioTarget;
  /** Seconds on a monotonic clock; injectable for tests. */
  now?: () => number;
}

/**
 * Audible scrubbing: while `scrubbing`, every playhead move fires a short grain per audible clip
 * through the realtime graph (so track mute, solo, fader and automation apply). Does nothing when the
 * user turned scrub audio off.
 */
export function useScrubAudio({ scrubbing, position, getSchedules, getGraph, now }: Options): void {
  const enabled = useScrubAudioStore((state) => state.enabled);
  const throttle = useRef(new ScrubGrainThrottle());
  const played = useRef(false);
  const latest = useRef({ getSchedules, getGraph, now });
  latest.current = { getSchedules, getGraph, now };

  const fire = useRef((at: number) => {
    const clock = latest.current.now ?? (() => performance.now() / 1000);
    if (!throttle.current.take(clock(), at)) return;
    try {
      const graph = latest.current.getGraph();
      void graph.resume().catch(() => {});
      played.current = true;
      graph.playScrubGrains(latest.current.getSchedules(at), at);
    } catch {
      /* audio unavailable (tests, locked-down browsers) */
    }
  });

  useEffect(() => {
    if (position === undefined || !scrubbing || !enabled || position === null) return;
    fire.current(position);
  }, [scrubbing, enabled, position]);

  const followsStore = position === undefined;
  useEffect(() => {
    if (!followsStore || !scrubbing || !enabled) return;
    return useTimelineStore.subscribe((state, previous) => {
      if (!state.isScrubbing || state.playbackState === "playing") return;
      if (state.scrubPosition === null || state.scrubPosition === previous.scrubPosition) return;
      fire.current(state.scrubPosition);
    });
  }, [followsStore, scrubbing, enabled]);

  useEffect(() => {
    if (scrubbing && enabled) return;
    throttle.current.reset();
    if (!played.current) return;
    played.current = false;
    try {
      latest.current.getGraph().stopScrubGrains();
    } catch {
      /* audio unavailable */
    }
  }, [scrubbing, enabled]);
}
