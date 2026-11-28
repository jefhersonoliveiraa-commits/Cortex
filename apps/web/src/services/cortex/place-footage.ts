/**
 * Córtex: put the raw recording(s) on the timeline so she can go straight to "Editar vídeo
 * completo" after picking a video from the gallery.
 *
 * The first video also sets the project's frame size (a 1080×1920 phone recording makes a
 * vertical project), so nothing gets letterboxed.
 */
import { interpretedDisplaySize, type MediaItem } from "@openreel/core";
import { useProjectStore } from "../../stores/project-store";

export async function placeFootageOnTimeline(mediaIds: readonly string[]): Promise<number> {
  const store = () => useProjectStore.getState();
  const items = mediaIds
    .map((id) => store().getMediaItem(id))
    .filter((item): item is MediaItem => !!item && (item.type === "video" || item.type === "image"));
  if (!items.length) return 0;

  const firstVideo = items.find((item) => item.type === "video" && item.metadata?.width && item.metadata?.height);
  const hasClips = store().project.timeline.tracks.some((track) => track.clips.length > 0);
  if (firstVideo && !hasClips) {
    const { width, height } = interpretedDisplaySize(firstVideo);
    const settings = store().project.settings;
    if (width > 0 && height > 0 && (width !== settings.width || height !== settings.height)) {
      await store().updateSettings({ width, height });
    }
  }

  let placed = 0;
  for (const item of items) {
    const duration = store().project.timeline.duration;
    const tracks = store().project.timeline.tracks;
    // Keep adding to the track that already holds footage; an empty project's footage goes on
    // its "Main"/"Principal" lane rather than a new track below the template's lanes.
    const trackId = (tracks.find((track) => track.type === "video" && !track.locked && track.clips.length > 0)
      ?? tracks.find((track) => track.type === "video" && !track.locked && /^(main|principal)$/i.test(track.name.trim())))?.id;
    const result = await store().placeMediaClip(item.id, trackId, hasClips || placed ? duration : 0);
    if (result.success) placed += 1;
  }
  return placed;
}

/** Video media in the library, oldest import first. */
export function libraryVideoIds(): string[] {
  return useProjectStore
    .getState()
    .project.mediaLibrary.items.filter((item) => item.type === "video" && !item.isPlaceholder)
    .map((item) => item.id);
}
