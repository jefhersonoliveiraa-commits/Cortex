/**
 * Córtex: tests for the Cloudflare Pages Functions (transcription + free AI chat).
 * They run the handlers directly with fake bindings; no network is used.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequestPost as transcribe, normalizeWhisperOutput } from "../functions/api/transcribe";
import { onRequest as ai, rewriteModel, resolveModel } from "../functions/api/ai/[[path]]";
import { checkAccess } from "../functions-lib/cortex-access";

const SITE = "https://cortex.pages.dev";

function post(path: string, body: string, headers: Record<string, string> = {}) {
  return new Request(`${SITE}${path}`, {
    method: "POST",
    body,
    headers: { Origin: SITE, "Content-Type": "text/plain", ...headers },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("access guard", () => {
  it("refuses other websites", () => {
    const res = checkAccess(post("/api/transcribe", "x", { Origin: "https://evil.example" }), {});
    expect(res?.status).toBe(403);
  });

  it("asks for the code only when one is configured", () => {
    expect(checkAccess(post("/api/transcribe", "x"), {})).toBeNull();
    expect(checkAccess(post("/api/transcribe", "x"), { CORTEX_ACCESS_CODE: "abc" })?.status).toBe(401);
    expect(checkAccess(post("/api/transcribe", "x", { "x-cortex-code": "abc" }), { CORTEX_ACCESS_CODE: "abc" })).toBeNull();
    expect(checkAccess(post("/api/transcribe", "x", { Authorization: "Bearer abc" }), { CORTEX_ACCESS_CODE: "abc" })).toBeNull();
    expect(checkAccess(post("/api/transcribe", "x", { Cookie: "a=1; cortex_code=abc" }), { CORTEX_ACCESS_CODE: "abc" })).toBeNull();
  });
});

describe("/api/transcribe", () => {
  it("sends the base64 audio to Whisper and returns tidy segments", async () => {
    const run = vi.fn().mockResolvedValue({
      text: " olá",
      segments: [
        { start: 0, end: 1.2, text: " olá ", words: [{ word: "olá", start: 0.1, end: 0.6 }] },
        { start: 2, end: 3, text: "   " },
      ],
    });
    const res = await transcribe({ request: post("/api/transcribe?language=pt", "UklGRg=="), env: { AI: { run } } });
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalledWith(
      "@cf/openai/whisper-large-v3-turbo",
      expect.objectContaining({ audio: "UklGRg==", language: "pt", task: "transcribe" }),
    );
    expect(await res.json()).toEqual({
      text: "olá",
      segments: [{ start: 0, end: 1.2, text: "olá", words: [{ word: "olá", start: 0.1, end: 0.6 }] }],
    });
  });

  it("rejects bodies that are not base64", async () => {
    const res = await transcribe({ request: post("/api/transcribe", "not base64!"), env: { AI: { run: vi.fn() } } });
    expect(res.status).toBe(400);
  });

  it("reports the daily quota in Portuguese", async () => {
    const run = vi.fn().mockRejectedValue(new Error("4006: daily free allocation of 10,000 neurons exceeded"));
    const res = await transcribe({ request: post("/api/transcribe", "UklGRg=="), env: { AI: { run } } });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("quota_exceeded");
  });

  it("ignores malformed model output", () => {
    expect(normalizeWhisperOutput(null)).toEqual({ text: "", segments: [] });
  });
});

describe("/api/ai", () => {
  it("swaps the public model id without parsing the body", () => {
    expect(rewriteModel('{"model":"cortex","messages":[]}', "gemini-x")).toBe('{"model":"gemini-x","messages":[]}');
    expect(resolveModel({})).toBe("gemini-flash-latest");
    expect(resolveModel({ GEMINI_MODEL: "gemini-3-flash" })).toBe("gemini-3-flash");
    expect(resolveModel({ GEMINI_MODEL: "bad model/../" })).toBe("gemini-flash-latest");
  });

  it("forwards chat requests to Gemini with the server key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"choices":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await ai({
      request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}', { "Content-Type": "application/json" }),
      env: { GEMINI_API_KEY: "k-123" },
      params: { path: ["chat", "completions"] },
    });
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer k-123");
    expect(init.body).toBe('{"model":"gemini-flash-latest","messages":[]}');
  });

  it("explains a missing key instead of failing silently", async () => {
    const res = await ai({
      request: post("/api/ai/chat/completions", "{}"),
      env: {},
      params: { path: ["chat", "completions"] },
    });
    expect(res.status).toBe(500);
  });

  it("only exposes chat and models", async () => {
    const res = await ai({ request: post("/api/ai/embeddings", "{}"), env: { GEMINI_API_KEY: "k" }, params: { path: "embeddings" } });
    expect(res.status).toBe(404);
  });
});
