/**
 * Córtex: read just the speech audio of a clip as 16 kHz mono samples, for transcription.
 *
 * Streams the file with mediabunny (WebCodecs decodes the audio on the phone's hardware) and
 * downmixes/resamples as it goes, so a 20-minute recording only ever holds ~77 MB of samples
 * in memory instead of the whole file plus a full-rate WAV copy. Needed on a Galaxy A54.
 */
export const SPEECH_SAMPLE_RATE = 16_000;

export interface SpeechAudioOptions {
  /** Source seconds to read (clip in/out points). */
  start?: number;
  end?: number;
  audioTrackIndex?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

export class NoSpeechAudioError extends Error {
  constructor(message = "Este vídeo não tem áudio para transcrever.") {
    super(message);
    this.name = "NoSpeechAudioError";
  }
}

export async function decodeSpeechSamples(file: Blob, options: SpeechAudioOptions = {}): Promise<Float32Array> {
  const { Input, ALL_FORMATS, BlobSource, AudioSampleSink } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    const track = tracks[options.audioTrackIndex ?? 0];
    if (!track) throw new NoSpeechAudioError();
    if (!(await track.canDecode())) {
      throw new NoSpeechAudioError("O navegador deste aparelho não consegue ler o áudio deste vídeo.");
    }
    const duration = await track.computeDuration();
    const start = Math.max(0, options.start ?? 0);
    const end = Math.min(duration, options.end ?? duration);
    if (!(end > start)) throw new NoSpeechAudioError();

    const out = new Float32Array(Math.ceil((end - start) * SPEECH_SAMPLE_RATE));
    const sourceRate = track.sampleRate;
    const ratio = sourceRate / SPEECH_SAMPLE_RATE;
    const sink = new AudioSampleSink(track);
    let planes: Float32Array[] = [];
    let lastReport = 0;

    for await (const sample of sink.samples(start, end)) {
      try {
        options.signal?.throwIfAborted();
        const frames = sample.numberOfFrames;
        const channels = sample.numberOfChannels;
        if (planes.length !== channels || planes[0].length < frames) {
          planes = Array.from({ length: channels }, () => new Float32Array(frames));
        }
        for (let c = 0; c < channels; c += 1) {
          sample.copyTo(planes[c].subarray(0, frames), { planeIndex: c, format: "f32-planar" });
        }
        // Output samples whose time falls inside this decoded packet. A small box filter
        // (average of the source samples each output sample covers) avoids harsh aliasing.
        const packetStart = sample.timestamp - start;
        const first = Math.max(0, Math.ceil(packetStart * SPEECH_SAMPLE_RATE));
        const last = Math.min(out.length, Math.floor((packetStart + frames / sourceRate) * SPEECH_SAMPLE_RATE));
        for (let j = first; j < last; j += 1) {
          const center = (j / SPEECH_SAMPLE_RATE - packetStart) * sourceRate;
          const from = Math.max(0, Math.floor(center - ratio / 2));
          const to = Math.min(frames, Math.max(from + 1, Math.floor(center + ratio / 2)));
          let sum = 0;
          for (let c = 0; c < channels; c += 1) {
            const plane = planes[c];
            for (let i = from; i < to; i += 1) sum += plane[i];
          }
          out[j] = sum / ((to - from) * channels);
        }
        const fraction = last / out.length;
        if (fraction - lastReport > 0.02) {
          lastReport = fraction;
          options.onProgress?.(fraction);
        }
      } finally {
        sample.close();
      }
    }
    options.onProgress?.(1);
    return out;
  } finally {
    try {
      (input as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.();
    } catch {
      // Closing is best effort.
    }
  }
}
