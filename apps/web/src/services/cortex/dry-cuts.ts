/**
 * Córtex: "Consertar cortes secos".
 *
 * A jump cut is "dry" when her voice is still sounding at the cut point: either a tiny piece was
 * taken out of a sentence that never stopped (a "picote", like the article "um" the automatic edit
 * used to cut as a filler), or the cut lands on the end or the start of a word. This finds those
 * cuts from the audio alone (no transcription) and gives back the missing bit of the original,
 * pushing the rest of the timeline later so nothing overlaps.
 *
 * Pure planning here (tested); services/cortex/dry-cuts-run.ts reads the audio and commits the
 * result as one undo step.
 */
import type { Clip, Project } from "@openreel/core";

/** Loudness frames of one source file: 10 ms each, in dB. */
export const DRY_STEP = 0.01;

export interface SourceLoudness {
  levels: Float32Array;
  /** At or above this level counts as her voice. */
  threshold: number;
}

export type DryCutKind = "picote" | "fim" | "inicio" | "ambos";

export interface DryCutFix {
  trackId: string;
  clipAId: string;
  clipBId: string;
  /** Timeline second of the cut (where clip B starts), before any fix. */
  at: number;
  /** Seconds of the original given back after clip A's end and before clip B's start. */
  extendA: number;
  extendB: number;
  kind: DryCutKind;
}

/** Removed pieces shorter than this, with speech on both sides, are given back whole. */
export const PICOTE_MAX = 0.3;
/** Longer speech past the cut is a take that was meant to go (or a sentence the AI split): leave it. */
const MAX_RESTORE = 0.6;
/** Breath left after the word ends / before it starts when a cut is moved. */
const PAD_AFTER = 0.06;
const PAD_BEFORE = 0.04;
/** Continuous quiet that ends a word. */
const QUIET_RUN = 0.12;
const EPS = 1e-3;

export function loudnessFromSamples(samples: Float32Array, sampleRate = 16_000): SourceLoudness {
  const size = Math.max(1, Math.round(sampleRate * DRY_STEP));
  const levels = new Float32Array(Math.ceil(samples.length / size));
  for (let f = 0; f < levels.length; f += 1) {
    let sum = 0;
    const end = Math.min(samples.length, (f + 1) * size);
    for (let i = f * size; i < end; i += 1) sum += samples[i] * samples[i];
    levels[f] = 10 * Math.log10(sum / Math.max(1, end - f * size) + 1e-10);
  }
  return { levels, threshold: speechThreshold(levels) };
}

/**
 * Halfway between the noise floor and her speaking level, but never more than 12 dB under her
 * voice: in a quiet room the halfway point is so low that breaths and room tone would count.
 */
export function speechThreshold(levels: Float32Array): number {
  if (!levels.length) return 0;
  const sorted = Float32Array.from(levels).sort();
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const floor = pick(0.1);
  const speech = pick(0.9);
  return Math.max(floor + (speech - floor) * 0.5, speech - 12);
}

/** Loudest frame in [from, to) source seconds. */
function peak(source: SourceLoudness, from: number, to: number): number {
  const first = Math.max(0, Math.floor(from / DRY_STEP + 1e-6));
  const last = Math.min(source.levels.length, Math.max(first + 1, Math.floor(to / DRY_STEP + 1e-6)));
  let max = -Infinity;
  for (let i = first; i < last; i += 1) max = Math.max(max, source.levels[i]);
  return max;
}

/** How long her voice keeps going from `time`, forward (1) or backward (-1), until a quiet run. */
function speechRun(source: SourceLoudness, time: number, direction: 1 | -1): number {
  const run = Math.round(QUIET_RUN / DRY_STEP);
  const limit = Math.round(1.5 / DRY_STEP);
  let index = direction === 1 ? Math.floor(time / DRY_STEP + 1e-6) : Math.floor(time / DRY_STEP + 1e-6) - 1;
  let quiet = 0;
  for (let k = 0; k < limit && index >= 0 && index < source.levels.length; k += 1, index += direction) {
    quiet = source.levels[index] < source.threshold ? quiet + 1 : 0;
    if (quiet >= run) return Math.max(0, (k + 1 - run) * DRY_STEP);
  }
  return limit * DRY_STEP;
}

const plainSpeed = (clip: Clip) => (clip.speed ?? 1) === 1 && !clip.reversed && !clip.speedKeyframes?.length;

/** The dry cuts on the project's unlocked video and audio tracks, in timeline order. */
export function findDryCuts(project: Project, loudness: ReadonlyMap<string, SourceLoudness>): DryCutFix[] {
  const fixes: DryCutFix[] = [];
  const seen = new Set<string>();
  for (const track of project.timeline.tracks) {
    if (track.locked || (track.type !== "video" && track.type !== "audio")) continue;
    const clips = [...track.clips].sort((a, b) => a.startTime - b.startTime);
    for (let i = 0; i + 1 < clips.length; i += 1) {
      const a = clips[i];
      const b = clips[i + 1];
      if (a.mediaId !== b.mediaId || !plainSpeed(a) || !plainSpeed(b)) continue;
      if (Math.abs(a.startTime + a.duration - b.startTime) > EPS) continue;
      const gap = b.inPoint - a.outPoint;
      if (gap < 0.02) continue;
      const source = loudness.get(a.mediaId);
      if (!source) continue;
      // The same cut on a linked audio track is fixed together with its picture.
      const key = `${b.startTime.toFixed(3)}:${a.mediaId}:${a.outPoint.toFixed(3)}`;
      if (seen.has(key)) continue;
      const loud = (from: number, to: number) => peak(source, from, to) >= source.threshold;
      const endCut = loud(a.outPoint - 0.04, a.outPoint) && loud(a.outPoint, a.outPoint + 0.06);
      const startCut = loud(b.inPoint - 0.06, b.inPoint) && loud(b.inPoint, b.inPoint + 0.04);
      if (!endCut && !startCut) continue;
      let extendA = 0;
      let extendB = 0;
      if (gap < PICOTE_MAX) {
        extendA = gap;
      } else {
        const after = endCut ? speechRun(source, a.outPoint, 1) : Infinity;
        const before = startCut ? speechRun(source, b.inPoint, -1) : Infinity;
        if (after <= MAX_RESTORE) extendA = Math.min(after + PAD_AFTER, gap);
        if (before <= MAX_RESTORE) extendB = Math.min(before + PAD_BEFORE, gap - extendA);
      }
      if (extendA + extendB < 0.01) continue;
      seen.add(key);
      fixes.push({
        trackId: track.id,
        clipAId: a.id,
        clipBId: b.id,
        at: b.startTime,
        extendA,
        extendB,
        kind: gap < PICOTE_MAX ? "picote" : extendA && extendB ? "ambos" : extendA ? "fim" : "inicio",
      });
    }
  }
  return fixes.sort((x, y) => x.at - y.at);
}

type Timed = { startTime: number; trackId?: string };

/**
 * The project with every fix applied: clip A plays longer, clip B starts earlier in the source,
 * and everything from the cut on (clips, text, shapes, captions, markers) moves later by the
 * restored time. Locked tracks are left as they are.
 */
export function restoreDryCuts(project: Project, fixes: readonly DryCutFix[]): Project {
  const locked = new Set(project.timeline.tracks.filter((t) => t.locked).map((t) => t.id));
  let tracks = project.timeline.tracks;
  let subtitles = project.timeline.subtitles ?? [];
  let markers = project.timeline.markers ?? [];
  const collections: Record<string, Timed[]> = {};
  const fields = ["textClips", "shapeClips", "svgClips", "stickerClips", "adjustmentLayers", "motionInstances"] as const;
  for (const field of fields) {
    const list = (project as unknown as Record<string, Timed[] | undefined>)[field];
    if (Array.isArray(list)) collections[field] = list;
  }

  // Latest first, so an earlier fix still finds its items at their original times.
  for (const fix of [...fixes].sort((x, y) => y.at - x.at)) {
    const delta = fix.extendA + fix.extendB;
    if (delta <= 0) continue;
    const at = fix.at - EPS;
    const mainTrack = tracks.find((t) => t.id === fix.trackId);
    const mainA = mainTrack?.clips.find((c) => c.id === fix.clipAId);
    const mainB = mainTrack?.clips.find((c) => c.id === fix.clipBId);
    if (!mainA || !mainB) continue;
    tracks = tracks.map((track) => {
      if (locked.has(track.id)) return track;
      // This track's copy of the cut: the clip itself, or a linked partner cut at the same spot.
      const pairA = track.clips.find((c) => c.mediaId === mainA.mediaId && Math.abs(c.startTime + c.duration - fix.at) < EPS && Math.abs(c.outPoint - mainA.outPoint) < EPS);
      const pairB = track.clips.find((c) => c.mediaId === mainB.mediaId && Math.abs(c.startTime - fix.at) < EPS && Math.abs(c.inPoint - mainB.inPoint) < EPS);
      return {
        ...track,
        clips: track.clips.map((clip) => {
          if (pairA && clip.id === pairA.id) return { ...clip, outPoint: clip.outPoint + fix.extendA, duration: clip.duration + fix.extendA };
          if (pairB && clip.id === pairB.id) {
            return { ...clip, inPoint: clip.inPoint - fix.extendB, duration: clip.duration + fix.extendB, startTime: clip.startTime + fix.extendA };
          }
          return clip.startTime >= at ? { ...clip, startTime: clip.startTime + delta } : clip;
        }),
      };
    });
    for (const field of Object.keys(collections)) {
      collections[field] = collections[field].map((item) =>
        item.startTime >= at && !(item.trackId && locked.has(item.trackId)) ? { ...item, startTime: item.startTime + delta } : item,
      );
    }
    subtitles = subtitles.map((cue) => {
      if (cue.endTime <= at) return cue;
      const move = (t: number) => (t >= at ? t + delta : t);
      return {
        ...cue,
        startTime: move(cue.startTime),
        endTime: move(cue.endTime),
        ...(cue.words ? { words: cue.words.map((w) => ({ ...w, startTime: move(w.startTime), endTime: move(w.endTime) })) } : {}),
      };
    });
    markers = markers.map((marker) => (marker.time >= at ? { ...marker, time: marker.time + delta } : marker));
  }

  const added = fixes.reduce((sum, fix) => sum + fix.extendA + fix.extendB, 0);
  return {
    ...project,
    ...collections,
    timeline: { ...project.timeline, tracks, subtitles, markers, duration: project.timeline.duration + added },
  } as Project;
}
