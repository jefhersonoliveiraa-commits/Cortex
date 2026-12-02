/**
 * Córtex: tests for the Cloudflare Pages Functions (transcription + free AI chat).
 * They run the handlers directly with fake bindings; no network is used.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequestPost as transcribe, normalizeWhisperOutput } from "../functions/api/transcribe";
import { onRequest as ai, rewriteModel, resolveModel, withThoughtSignatures, withoutGeminiExtras } from "../functions/api/ai/[[path]]";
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
    // Whitespace keep-alive bytes come first; the body is still valid JSON.
    expect(JSON.parse(await res.text())).toEqual({ choices: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer k-123");
    expect(init.body).toBe('{"reasoning_effort":"low","model":"gemini-flash-latest","messages":[]}');
  });

  it("reports Gemini errors inside the already-open reply", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('[{"error":{"code":400,"message":"Too many tools"}}]', { status: 400 })));
    const res = await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}'), env: { GEMINI_API_KEY: "k" }, params: { path: ["chat", "completions"] } });
    expect(JSON.parse(await res.text())).toEqual({ error: { message: "Too many tools", code: 400 } });
  });

  it("adds Google's placeholder signature to tool calls that lost theirs, and keeps real ones", () => {
    const body = JSON.stringify({ model: "m", messages: [
      { role: "assistant", tool_calls: [{ id: "a", function: { name: "x", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: "ok" },
      { role: "assistant", tool_calls: [{ id: "b", function: { name: "y", arguments: "{}" }, extra_content: { google: { thought_signature: "real" } } }] },
    ] });
    const out = JSON.parse(withThoughtSignatures(body));
    expect(out.messages[0].tool_calls[0].extra_content.google.thought_signature).toBe("skip_thought_signature_validator");
    expect(out.messages[2].tool_calls[0].extra_content.google.thought_signature).toBe("real");
    expect(withThoughtSignatures('{"messages":[]}')).toBe('{"messages":[]}');
  });

  it("falls back to a lighter Gemini model when the main one is overloaded", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('[{"error":{"code":503,"message":"This model is currently experiencing high demand."}}]', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"choices":[{"message":{"content":"ok"}}]}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}'), env: { GEMINI_API_KEY: "k" }, params: { path: ["chat", "completions"] } });
    expect(JSON.parse(await res.text())).toEqual({ choices: [{ message: { content: "ok" } }] });
    expect(fetchMock.mock.calls[1][1].body).toContain('"model":"gemini-flash-lite-latest"');
  });

  it("asks Inferway's free Qwen right after the main Gemini model, without Gemini's signatures", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('{"error":{"code":429,"message":"quota"}}', { status: 429 }))
      .mockResolvedValueOnce(new Response('{"choices":[{"message":{"content":"qwen"}}]}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const body = JSON.stringify({ model: "cortex", messages: [{ role: "assistant", tool_calls: [{ id: "a", function: { name: "x", arguments: "{}" }, extra_content: { google: { thought_signature: "s" } } }] }] });
    const res = await ai({ request: post("/api/ai/chat/completions", body), env: { GEMINI_API_KEY: "g", INFERWAY_API_KEY: "i-key" }, params: { path: ["chat", "completions"] } });
    expect(JSON.parse(await res.text())).toEqual({ choices: [{ message: { content: "qwen" } }] });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe("https://api.inferway.ai/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer i-key");
    expect(init.body).toContain('"model":"inferway/qwen3.8-27b-uncensored"');
    expect(init.body).not.toContain("extra_content");
    // Gemini never sees the Inferway key, and Inferway never sees Google's.
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer g");
  });

  it("moves on to Flash-Lite when Inferway refuses (bad key or empty wallet)", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("{}", { status: 503 }))
      .mockResolvedValueOnce(new Response("{}", { status: 402 }))
      .mockResolvedValueOnce(new Response('{"choices":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}'), env: { GEMINI_API_KEY: "g", INFERWAY_API_KEY: "i" }, params: { path: ["chat", "completions"] } });
    expect(JSON.parse(await res.text())).toEqual({ choices: [] });
    expect(fetchMock.mock.calls[2][1].body).toContain('"model":"gemini-flash-lite-latest"');
  });

  it("can be pinned to Inferway for a test", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"choices":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await (await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}', { "X-Cortex-Provider": "inferway" }), env: { GEMINI_API_KEY: "g", INFERWAY_API_KEY: "i" }, params: { path: ["chat", "completions"] } })).text();
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.inferway.ai/v1/chat/completions");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("works with only the Inferway key", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"choices":[]}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await (await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}'), env: { INFERWAY_API_KEY: "i" }, params: { path: ["chat", "completions"] } })).text();
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.inferway.ai/v1/chat/completions");
    expect(withoutGeminiExtras('{"messages":[]}')).toBe('{"messages":[]}');
  });

  it("explains an overloaded Gemini in Portuguese when every model is busy", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response('[{"error":{"code":503,"message":"This model is currently experiencing high demand."}}]', { status: 503 })));
    const res = await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","messages":[]}'), env: { GEMINI_API_KEY: "k" }, params: { path: ["chat", "completions"] } });
    expect(JSON.parse(await res.text()).error.message).toMatch(/sobrecarregada/);
  });

  it("keeps an explicit reasoning level and passes streams straight through", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("data: [DONE]\n\n", { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await ai({ request: post("/api/ai/chat/completions", '{"model":"cortex","stream":true,"reasoning_effort":"high"}'), env: { GEMINI_API_KEY: "k" }, params: { path: ["chat", "completions"] } });
    expect(await res.text()).toBe("data: [DONE]\n\n");
    expect(fetchMock.mock.calls[0][1].body).toBe('{"model":"gemini-flash-latest","stream":true,"reasoning_effort":"high"}');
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
