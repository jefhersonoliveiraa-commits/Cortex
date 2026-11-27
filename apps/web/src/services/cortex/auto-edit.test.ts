import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolResult } from "@openreel/agent";
import { useProjectStore } from "../../stores/project-store";
import { useAIConnectionStore } from "../../stores/ai-connection-store";
import { EditingSession } from "../agent/editing-session";
import { executeEditingTool } from "../agent/editing-tools";
import { runAutoEdit, wordsFromChunks } from "./auto-edit";
import { DEFAULT_CORTEX_STYLE } from "./style";

vi.mock("./speech-audio", () => ({
  decodeSpeechSamples: vi.fn(async () => new Float32Array(16_000)),
}));

/** Spoken words for the fixture recording (seconds from the start of the clip). */
const SPOKEN = [
  // First attempt, abandoned: the AI should drop segment 0.
  { text: "Oi", start: 0.5, end: 0.8 },
  { text: "gente,", start: 0.85, end: 1.2 },
  { text: "errei.", start: 1.25, end: 1.6 },
  // Long pause 1.6 → 4.0
  { text: "Oi", start: 4.0, end: 4.3 },
  { text: "gente,", start: 4.35, end: 4.7 },
  { text: "éé", start: 4.75, end: 5.2 },
  { text: "hoje", start: 5.25, end: 5.6 },
  { text: "vamos", start: 5.65, end: 6.0 },
  { text: "falar", start: 6.05, end: 6.4 },
  { text: "de", start: 6.45, end: 6.6 },
  { text: "café!", start: 6.65, end: 7.2 },
];

class FakeWorker {
  listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  addEventListener(type: string, fn: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  postMessage(message: { requestId: string; model: string; language: string }) {
    expect(message.model).toBe("cloud");
    expect(message.language).toBe("pt");
    queueMicrotask(() =>
      this.listeners.get("message")?.forEach((fn) =>
        fn({ data: { requestId: message.requestId, type: "result", words: SPOKEN, chunks: [] } } as MessageEvent),
      ),
    );
  }
  terminate() {}
}

function data(result: ToolResult): Record<string, unknown> {
  expect(result.ok, result.error?.message).toBe(true);
  return result.data as Record<string, unknown>;
}

beforeEach(async () => {
  vi.stubGlobal("Worker", FakeWorker);
  useProjectStore.getState().createNewProject("Café");
  const { project } = useProjectStore.getState();
  useProjectStore.setState({ project: { ...project, mediaLibrary: { items: [{
    id: "raw", name: "bruto.mp4", type: "video", blob: new Blob(["fixture"]),
    fileHandle: null, thumbnailUrl: null, waveformData: null,
    metadata: { duration: 10, width: 1080, height: 1920, frameRate: 30, codec: "avc", sampleRate: 48000, channels: 2, fileSize: 7 },
  }] } } });
  // Put the raw recording on the timeline, as she would after importing it.
  const session = new EditingSession();
  const handle = session.beginTransaction();
  const { trackId } = data(await executeEditingTool("add_track", { trackType: "video" }, session));
  data(await executeEditingTool("add_clip", { trackId, mediaId: "raw", startTime: 0 }, session));
  await session.commitTransaction(handle, "fixture");
  useAIConnectionStore.setState({ provider: "compatible", baseUrl: "https://cortex.test/api/ai", model: "cortex", apiKey: "" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runAutoEdit", () => {
  it("cuts the bad take, the pause and the filler, adds captions and a zoom, as one undo step", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: '{"cortes":[{"de":0,"ate":0,"motivo":"começo falso"}],"zooms":[1],"titulo":"Café"}' } }],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const stages: string[] = [];
    const report = await runAutoEdit({ style: DEFAULT_CORTEX_STYLE, onProgress: (p) => stages.push(p.stage) });

    expect(new Set(stages)).toEqual(new Set(["audio", "transcricao", "ia", "montagem"]));
    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(body.model).toBe("cortex");
    expect(body.messages[1].content).toContain("[0] 0:00.5 Oi gente, errei.");

    expect(report.badTakes).toBe(1);
    expect(report.fillers).toBe(1);
    expect(report.title).toBe("Café");
    expect(report.removedSeconds).toBeGreaterThan(5);

    const project = useProjectStore.getState().project;
    const clips = project.timeline.tracks.flatMap((t) => t.clips);
    const kept = clips.reduce((sum, c) => sum + c.duration, 0);
    expect(kept).toBeCloseTo(10 - report.removedSeconds, 1);

    const captions = project.timeline.subtitles.map((s) => s.text);
    expect(captions.join(" ")).toBe("Oi gente, hoje vamos falar de café!");
    expect(captions.join(" ")).not.toContain("éé");
    expect(project.timeline.subtitles[0].words?.length).toBeGreaterThan(0);

    const scaleKeys = clips.flatMap((c) => c.keyframes).filter((k) => k.property === "scale.x");
    expect(scaleKeys.map((k) => k.value)).toContain(DEFAULT_CORTEX_STYLE.zoomScale);

    await useProjectStore.getState().undo();
    const restored = useProjectStore.getState().project;
    expect(restored.timeline.subtitles).toHaveLength(0);
    expect(restored.timeline.tracks.flatMap((t) => t.clips)[0].duration).toBeCloseTo(10, 3);
  });

  it("still cuts pauses and fillers when the AI quota is used up", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 429 })));
    const report = await runAutoEdit({ style: DEFAULT_CORTEX_STYLE });
    expect(report.badTakes).toBe(0);
    expect(report.fillers).toBe(1);
    expect(report.aiNote).toMatch(/cota/);
    expect(report.removedSeconds).toBeGreaterThan(2);
  });

  it("explains what to do when the timeline is empty", async () => {
    useProjectStore.getState().createNewProject("Vazio");
    await expect(runAutoEdit({ style: DEFAULT_CORTEX_STYLE })).rejects.toThrow("Coloque o vídeo bruto na timeline");
  });
});

describe("wordsFromChunks", () => {
  it("spreads a segment's time over its words by length", () => {
    const words = wordsFromChunks([{ text: " oi gente", timestamp: [0, 1.4] }]);
    expect(words.map((w) => w.text)).toEqual(["oi", "gente"]);
    expect(words[1].end).toBeCloseTo(1.4);
    expect(words[0].end).toBeCloseTo(0.4);
  });
});
