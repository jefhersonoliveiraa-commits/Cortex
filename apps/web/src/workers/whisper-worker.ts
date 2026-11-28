/// <reference lib="webworker" />

import {
  DEFAULT_WHISPER_MODEL,
  WHISPER_MODELS,
  isWhisperModelKey,
  type WhisperModelKey,
} from "./whisper-models";
import { ortWasmPathsFor, pickOnnxThreads } from "./whisper-threads";
import { transcribeInCloud } from "./cloud-transcribe";

const MODEL_HOST = "https://media.openreel.video/models/";

// Córtex: transformers.js (~800 KB) is only needed for on-device models. The default "cloud"
// model never loads it, so phones skip downloading and parsing it for every transcription.
type Transformers = typeof import("@huggingface/transformers");
let transformers: Promise<Transformers> | null = null;
let wantDesktopThreads = false;
function loadTransformers(): Promise<Transformers> {
  transformers ??= import("@huggingface/transformers").then((mod) => {
    const { env } = mod;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = MODEL_HOST;
    env.remotePathTemplate = "{model}/resolve/{revision}/";
    env.useBrowserCache = true;
    // transformers.js defaults to fetching the onnxruntime WASM from a CDN; use the one set the app ships instead (works offline).
    if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = ortWasmPathsFor(self.location.href, import.meta.env.DEV);
    configureThreads(env, wantDesktopThreads);
    return mod;
  });
  return transformers;
}

let threadsConfigured = false;
/** Desktop-only multi-threaded ONNX wasm; the main thread tells us via `desktop`. */
function configureThreads(env: Transformers["env"], desktop: boolean): void {
  if (threadsConfigured) return;
  threadsConfigured = true;
  if (!desktop || !self.crossOriginIsolated) return;
  const onnxWasm = env.backends.onnx.wasm;
  if (onnxWasm) {
    onnxWasm.numThreads = pickOnnxThreads(true, navigator.hardwareConcurrency, true);
    onnxWasm.proxy = false;
  }
}

interface WhisperOutput {
  text: string;
  chunks?: Array<{
    text: string;
    timestamp: [number | null, number | null];
  }>;
}

type WhisperPipeline = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<WhisperOutput | WhisperOutput[]>;
const createPipeline = async (
  task: string,
  model: string,
  options: Record<string, unknown>,
): Promise<WhisperPipeline> => {
  const { pipeline } = await loadTransformers();
  return (pipeline as unknown as (task: string, model: string, options: Record<string, unknown>) => Promise<WhisperPipeline>)(task, model, options);
};
interface LoadedWhisperModel {
  readonly transcriber: WhisperPipeline;
  readonly backend: "webgpu" | "wasm";
}

const transcriberPromises = new Map<
  WhisperModelKey,
  Promise<LoadedWhisperModel>
>();

function post(requestId: string, payload: Record<string, unknown>): void {
  self.postMessage({ requestId, ...payload });
}

function progressCallback(requestId: string) {
  return (event: Record<string, unknown>) => {
    post(requestId, {
      type: "model-progress",
      status: event.status,
      file: event.file,
      progress: event.progress,
      loaded: event.loaded,
      total: event.total,
    });
  };
}

async function createWhisperModel(
  requestId: string,
  modelKey: WhisperModelKey,
): Promise<LoadedWhisperModel> {
  const modelId = WHISPER_MODELS[modelKey].id;
  const canUseWebGPU = modelKey === "accurate" && "gpu" in navigator;

  if (canUseWebGPU) {
    try {
      const transcriber = await createPipeline(
        "automatic-speech-recognition",
        modelId,
        {
          device: "webgpu",
          dtype: "q4",
          progress_callback: progressCallback(requestId),
        },
      );
      return { transcriber, backend: "webgpu" };
    } catch (error) {
      console.warn("[Whisper] WebGPU unavailable; falling back to WASM", error);
    }
  }

  const transcriber = await createPipeline(
    "automatic-speech-recognition",
    modelId,
    {
      device: "wasm",
      dtype: "q4",
      progress_callback: progressCallback(requestId),
    },
  );
  return { transcriber, backend: "wasm" };
}

function loadModel(
  requestId: string,
  modelKey: WhisperModelKey,
): Promise<LoadedWhisperModel> {
  let modelPromise = transcriberPromises.get(modelKey);
  if (!modelPromise) {
    modelPromise = createWhisperModel(requestId, modelKey);
    transcriberPromises.set(modelKey, modelPromise);
    modelPromise.catch(() => {
      transcriberPromises.delete(modelKey);
    });
  }
  return modelPromise;
}

self.onmessage = async (
  event: MessageEvent<{
    requestId: string;
    type: "load" | "transcribe";
    audio?: Float32Array;
    language?: string;
    model?: WhisperModelKey;
    desktop?: boolean;
  }>,
) => {
  const { requestId, type, audio, language } = event.data;
  wantDesktopThreads ||= event.data.desktop === true;
  const modelKey = isWhisperModelKey(event.data.model)
    ? event.data.model
    : DEFAULT_WHISPER_MODEL;
  try {
    if (modelKey === "cloud") {
      // Córtex: nothing to download; the audio is sent in short pieces to /api/transcribe.
      if (type === "load") {
        post(requestId, { type: "ready", model: modelKey, backend: "cloud" });
        return;
      }
      if (!audio?.length) throw new Error("O clipe selecionado não tem áudio que dê para ler.");
      const result = await transcribeInCloud(audio, {
        endpoint: new URL("/api/transcribe", self.location.origin).toString(),
        language,
        onProgress: (progress) => post(requestId, { type: "transcription-progress", progress }),
      });
      post(requestId, {
        type: "result",
        text: result.text,
        chunks: result.chunks,
        words: result.words,
        model: modelKey,
        backend: "cloud",
      });
      return;
    }
    const { transcriber, backend } = await loadModel(requestId, modelKey);
    if (type === "load") {
      post(requestId, { type: "ready", model: modelKey, backend });
      return;
    }
    if (!audio?.length) throw new Error("The selected clip has no decodable audio.");

    post(requestId, { type: "transcription-progress", progress: 0.05 });
    const output = await transcriber(audio, {
      language,
      task: "transcribe",
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    const result = Array.isArray(output) ? output[0] : output;
    post(requestId, {
      type: "result",
      text: result.text,
      chunks: result.chunks ?? [],
      model: modelKey,
      backend,
    });
  } catch (error) {
    post(requestId, {
      type: "error",
      message: error instanceof Error ? error.message : "Local transcription failed.",
    });
  }
};

export {};
