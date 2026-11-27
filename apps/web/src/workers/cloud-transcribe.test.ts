import { describe, expect, it, vi } from "vitest";
import {
  CLOUD_SAMPLE_RATE,
  CloudTranscriptionError,
  encodeWavBase64,
  planChunks,
  transcribeInCloud,
} from "./cloud-transcribe";

const seconds = (s: number) => s * CLOUD_SAMPLE_RATE;

/** Loud tone everywhere except short silent gaps at the given second marks. */
function speechWithGaps(totalSeconds: number, gapsAt: number[]): Float32Array {
  const samples = new Float32Array(seconds(totalSeconds));
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i / 3) * 0.5;
  for (const gap of gapsAt) samples.fill(0, seconds(gap) - 800, seconds(gap) + 800);
  return samples;
}

describe("encodeWavBase64", () => {
  it("writes a 16 kHz mono 16-bit WAV header", () => {
    const bytes = Uint8Array.from(atob(encodeWavBase64(new Float32Array([0, 1, -1]))), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe("WAVE");
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(6);
    expect(view.getInt16(46, true)).toBe(0x7fff);
    expect(view.getInt16(48, true)).toBe(-0x8000);
  });
});

describe("planChunks", () => {
  it("keeps short audio in one piece", () => {
    expect(planChunks(new Float32Array(seconds(70)))).toEqual([[0, seconds(70)]]);
  });

  it("covers the whole recording without gaps or overlaps", () => {
    const total = seconds(20 * 60);
    const ranges = planChunks(new Float32Array(total));
    expect(ranges[0][0]).toBe(0);
    expect(ranges.at(-1)?.[1]).toBe(total);
    for (let i = 1; i < ranges.length; i += 1) expect(ranges[i][0]).toBe(ranges[i - 1][1]);
    expect(ranges.length).toBeGreaterThanOrEqual(19);
    expect(ranges.length).toBeLessThanOrEqual(21);
  });

  it("cuts at the quiet moment near each boundary", () => {
    const ranges = planChunks(speechWithGaps(150, [62.5, 121]));
    expect(Math.abs(ranges[0][1] - seconds(62.5))).toBeLessThan(900);
    expect(Math.abs(ranges[1][1] - seconds(121))).toBeLessThan(900);
  });
});

describe("transcribeInCloud", () => {
  const ok = (segments: unknown[]) =>
    new Response(JSON.stringify({ text: "", segments }), { status: 200 });

  it("offsets each piece's timestamps and keeps the original order", async () => {
    const samples = speechWithGaps(130, [60]);
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok([{ start: 1, end: 2, text: "olá gente", words: [{ word: "olá", start: 1, end: 1.4 }] }]))
      .mockResolvedValueOnce(ok([{ start: 0.5, end: 3, text: "tudo bem?" }]));
    const result = await transcribeInCloud(samples, {
      endpoint: "https://cortex.test/api/transcribe",
      language: "pt",
      fetchImpl,
      concurrency: 1,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(String(fetchImpl.mock.calls[0][0])).toContain("language=pt");
    expect(result.chunks[0]).toEqual({ text: " olá gente", timestamp: [1, 2] });
    expect(result.chunks[1].timestamp[0]).toBeGreaterThan(60);
    expect(result.words[0]).toEqual({ text: "olá", start: 1, end: 1.4 });
    expect(result.text).toBe("olá gente tudo bem?");
  });

  it("stops at once when the daily quota is used up", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "quota_exceeded", message: "A cota acabou." }), { status: 429 }),
    );
    const promise = transcribeInCloud(new Float32Array(seconds(10)), {
      endpoint: "https://cortex.test/api/transcribe",
      fetchImpl,
    });
    await expect(promise).rejects.toBeInstanceOf(CloudTranscriptionError);
    await expect(promise).rejects.toThrow("A cota acabou.");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a server error before giving up", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response("{}", { status: 502 }))
        .mockResolvedValueOnce(ok([{ start: 0, end: 1, text: "oi" }]));
      const promise = transcribeInCloud(new Float32Array(seconds(5)), {
        endpoint: "https://cortex.test/api/transcribe",
        fetchImpl,
      });
      await vi.runAllTimersAsync();
      const result = await promise;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(result.text).toBe("oi");
    } finally {
      vi.useRealTimers();
    }
  });
});
