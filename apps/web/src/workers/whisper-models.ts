export type WhisperModelKey = "cloud" | "accurate" | "fast";

interface WhisperModelDefinition {
  readonly id: string;
  readonly label: string;
  readonly shortLabel: string;
  readonly downloadSize: string;
  readonly description: string;
}

export const WHISPER_MODELS: Record<WhisperModelKey, WhisperModelDefinition> = {
  // Córtex: transcription on Cloudflare Workers AI. Nothing to download, light on the phone.
  cloud: {
    id: "@cf/openai/whisper-large-v3-turbo",
    label: "Nuvem Córtex · Whisper Large V3 Turbo",
    shortLabel: "Nuvem Córtex",
    downloadSize: "Nada para baixar",
    description: "Transcreve no Cloudflare; só o áudio sai do aparelho",
  },
  accurate: {
    id: "onnx-community/whisper-large-v3-turbo_timestamped",
    label: "Accurate · Large V3 Turbo",
    shortLabel: "Large V3 Turbo",
    downloadSize: "About 760 MB",
    description: "Best local accuracy; WebGPU recommended",
  },
  fast: {
    id: "onnx-community/whisper-tiny",
    label: "Fast · Whisper Tiny",
    shortLabel: "Whisper Tiny",
    downloadSize: "About 100 MB",
    description: "Fastest option for drafts and lower-memory devices",
  },
};

export const DEFAULT_WHISPER_MODEL: WhisperModelKey = "cloud";

export function isWhisperModelKey(value: unknown): value is WhisperModelKey {
  return value === "cloud" || value === "accurate" || value === "fast";
}

/** True for models that run on the server instead of being downloaded into the browser. */
export function isCloudWhisperModel(value: WhisperModelKey): boolean {
  return value === "cloud";
}
