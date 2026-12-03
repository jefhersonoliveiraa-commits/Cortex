/**
 * Córtex: runs "Consertar cortes secos" on the open project. Reads each source video's audio once,
 * finds the dry cuts (dry-cuts.ts) and commits the fix as ONE timeline edit, so one Desfazer
 * brings the old cuts back.
 */
import { diffPlan } from "@openreel/core/editing/premiere-edits";
import { useProjectStore } from "../../stores/project-store";
import { decodeSpeechSamples, NoSpeechAudioError } from "./speech-audio";
import { findDryCuts, loudnessFromSamples, restoreDryCuts, type DryCutFix, type SourceLoudness } from "./dry-cuts";

export interface DryCutsReport {
  fixes: DryCutFix[];
  addedSeconds: number;
  /** Source files that could not be read (missing or without audio). */
  skipped: string[];
}

export interface DryCutsProgress {
  fraction: number;
  message: string;
}

export async function fixDryCuts(options: { signal?: AbortSignal; onProgress?: (progress: DryCutsProgress) => void } = {}): Promise<DryCutsReport> {
  const { signal } = options;
  const start = useProjectStore.getState();
  if (!start.hasOpenProject) throw new Error("Abra um projeto primeiro.");
  const project = start.project;

  // Each source file used on an unlocked picture or sound track, with the audio track its clips use.
  const sources = new Map<string, number | undefined>();
  for (const track of project.timeline.tracks) {
    if (track.locked || (track.type !== "video" && track.type !== "audio")) continue;
    for (const clip of track.clips) if (clip.mediaId && !sources.has(clip.mediaId)) sources.set(clip.mediaId, clip.audioTrackIndex);
  }
  if (!sources.size) throw new Error("Não há vídeo na timeline para conferir.");

  const loudness = new Map<string, SourceLoudness>();
  const skipped: string[] = [];
  const ids = [...sources.keys()];
  for (let i = 0; i < ids.length; i += 1) {
    signal?.throwIfAborted();
    const media = project.mediaLibrary.items.find((item) => item.id === ids[i]);
    if (!media) continue;
    const label = ids.length > 1 ? ` (${i + 1} de ${ids.length})` : "";
    options.onProgress?.({ fraction: i / ids.length, message: `Ouvindo os cortes${label}…` });
    const blob = media.blob ?? (media.fileHandle ? await media.fileHandle.getFile().catch(() => null) : null);
    if (!blob) {
      skipped.push(media.name);
      continue;
    }
    try {
      // The samples are dropped right after: only 100 numbers per second stay in memory.
      const samples = await decodeSpeechSamples(blob, {
        audioTrackIndex: sources.get(ids[i]),
        signal,
        onProgress: (f) => options.onProgress?.({ fraction: (i + f) / ids.length, message: `Ouvindo os cortes${label}…` }),
      });
      loudness.set(ids[i], loudnessFromSamples(samples));
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!(error instanceof NoSpeechAudioError)) console.warn("[Córtex] Could not read audio for dry cuts:", error);
      skipped.push(media.name);
    }
  }
  signal?.throwIfAborted();

  const current = useProjectStore.getState();
  if (current.project.id !== project.id) throw new Error("O projeto mudou enquanto eu conferia. Tente de novo.");
  // Plan on the project as it is now: she may have edited while the audio was being read.
  const fixes = findDryCuts(current.project, loudness);
  if (!fixes.length) return { fixes, addedSeconds: 0, skipped };
  const plan = diffPlan(current.project, restoreDryCuts(current.project, fixes), "Córtex: consertar cortes secos");
  const result = current.commitTimelineToolEdit(plan);
  if (!result.success) throw new Error(result.error?.message ?? "Não consegui consertar os cortes.");
  return { fixes, addedSeconds: fixes.reduce((sum, fix) => sum + fix.extendA + fix.extendB, 0), skipped };
}
