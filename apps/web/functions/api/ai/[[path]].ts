/**
 * Córtex: /api/ai/* — the free "Córtex IA" chat endpoint.
 *
 * The editor talks to this as an ordinary OpenAI-compatible endpoint (base URL
 * `<site>/api/ai`, model `cortex`). This function forwards the request to Google's
 * OpenAI-compatible Gemini endpoint with the GEMINI_API_KEY secret stored in Cloudflare,
 * so no key ever reaches the browser.
 *
 * Secrets / variables (Cloudflare Pages → Settings → Variables and Secrets):
 *   GEMINI_API_KEY      required — free key from https://aistudio.google.com/apikey
 *   GEMINI_MODEL        optional — defaults to "gemini-flash-latest"
 *   CORTEX_ACCESS_CODE  optional — see functions-lib/cortex-access.ts
 *   INFERWAY_API_KEY    optional — free daily Qwen quota at https://inferway.ai, tried right after the
 *                       main Gemini model fails (overloaded, out of quota, timed out)
 *   INFERWAY_MODEL      optional — defaults to "inferway/qwen3.8-27b-uncensored"
 */
import { checkAccess, corsHeaders, jsonResponse, type CortexEnv } from "../../../functions-lib/cortex-access";

interface Env extends CortexEnv {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  INFERWAY_API_KEY?: string;
  INFERWAY_MODEL?: string;
}

interface Context {
  request: Request;
  env: Env;
  params: { path?: string | string[] };
  waitUntil?: (promise: Promise<unknown>) => void;
}

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_MODEL = "gemini-flash-latest";
/** Tried in order when the main model answers 429/500/503 (each model has its own free quota). */
// Gemini 2.5 was shut down on 16/10/2026; these are on the free tier now.
const FALLBACK_MODELS = ["gemini-flash-lite-latest", "gemini-3.6-flash"];
const RETRYABLE = new Set([429, 500, 502, 503, 504, 524]);
const INFERWAY_BASE = "https://api.inferway.ai/v1";
const DEFAULT_INFERWAY_MODEL = "inferway/qwen3.8-27b-uncensored";
/** Inferway also answers 401/402/403 when its key is wrong or the free quota needs the (empty) wallet: move on. */
const INFERWAY_SKIP = new Set([401, 402, 403, 404, 408, 413, 422]);
/** The main model may think for a while; a fallback only gets a shorter try so the whole reply stays bounded. */
const FALLBACK_TIMEOUT_MS = 60_000;
const PUBLIC_MODEL = "cortex";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 90_000;
/** iPhone Safari drops a request that gets no bytes for ~60 s; Gemini can think longer than that. */
const KEEP_ALIVE_MS = 8_000;

export function resolveModel(env: Env): string {
  const configured = env.GEMINI_MODEL?.trim();
  return configured && /^[\w.-]+$/.test(configured) ? configured : DEFAULT_MODEL;
}

export function resolveInferwayModel(env: Env): string {
  const configured = env.INFERWAY_MODEL?.trim();
  return configured && /^[\w./-]+$/.test(configured) ? configured : DEFAULT_INFERWAY_MODEL;
}

/** Gemini's thought signatures ride on tool calls; other providers get the plain OpenAI shape. */
export function withoutGeminiExtras(body: string): string {
  if (!body.includes('"extra_content"')) return body;
  try {
    const parsed = JSON.parse(body) as { messages?: Array<{ tool_calls?: Array<Record<string, unknown>> }> };
    for (const message of parsed.messages ?? []) for (const call of message.tool_calls ?? []) delete call.extra_content;
    return JSON.stringify(parsed);
  } catch {
    return body;
  }
}

/**
 * Swap the public model id for the configured Gemini model without parsing the (large,
 * tool-heavy) request body, which keeps this inside the free plan's CPU budget.
 */
export function rewriteModel(body: string, model: string): string {
  return body.replace(/"model"\s*:\s*"[^"]*"/, `"model":"${model}"`);
}

/**
 * Ask for light thinking unless the editor chose a level: editing turns are tool calls, and
 * deep thinking mostly adds the latency that made phones give up on the request.
 */
export function withLightReasoning(body: string): string {
  if (/"reasoning_effort"\s*:/.test(body)) return body;
  return body.replace(/^\s*\{/, '{"reasoning_effort":"low",');
}

/**
 * Gemini 3 rejects a follow-up request whose earlier tool call lost its thought signature (old saved
 * chats, other clients). Google documents a placeholder for that case; only the first call of each
 * assistant message needs one. Parsed only when the body has tool calls without any signature.
 */
export function withThoughtSignatures(body: string): string {
  if (!body.includes('"tool_calls"')) return body;
  try {
    const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; tool_calls?: Array<Record<string, unknown>> }> };
    let changed = false;
    for (const message of parsed.messages ?? []) {
      const first = message.role === "assistant" ? message.tool_calls?.[0] : undefined;
      if (first && !first.extra_content) {
        first.extra_content = { google: { thought_signature: "skip_thought_signature_validator" } };
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsed) : body;
  } catch {
    return body;
  }
}

/** Gemini errors come as {error:{...}} or [{error:{...}}]; keep only a safe message and code. */
export function upstreamError(status: number, text: string): { error: { message: string; code: number } } {
  let message = "";
  try {
    const parsed = JSON.parse(text) as unknown;
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const inner = first && typeof first === "object" ? (first as { error?: { message?: unknown } }).error : undefined;
    if (inner && typeof inner.message === "string") message = inner.message.slice(0, 300);
  } catch { /* not JSON */ }
  if (status === 429) message = "A cota grátis da IA acabou por agora. Espere um minuto e tente de novo.";
  else if (status === 503 || status === 500 || /high demand|overloaded|unavailable/i.test(message)) {
    message = "A IA do Google está sobrecarregada agora. Espere alguns segundos e tente de novo.";
  }
  return { error: { message: message || `O Gemini respondeu com erro ${status}.`, code: status } };
}

export const onRequest = async (context: Context): Promise<Response> => {
  const { request, env, params } = context;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  const denied = checkAccess(request, env);
  if (denied) return denied;

  const path = (Array.isArray(params.path) ? params.path : [params.path ?? ""]).join("/");

  if (path === "models" && request.method === "GET") {
    return jsonResponse(
      { object: "list", data: [{ id: PUBLIC_MODEL, object: "model", owned_by: "cortex" }] },
      200,
      request,
    );
  }
  if (path !== "chat/completions" || request.method !== "POST") {
    return jsonResponse({ error: "not_found" }, 404, request);
  }

  const key = env.GEMINI_API_KEY?.trim() ?? "";
  const inferwayKey = env.INFERWAY_API_KEY?.trim() ?? "";
  if (!key && !inferwayKey) {
    return jsonResponse(
      {
        error: { message: "GEMINI_API_KEY não foi configurada no Cloudflare." },
      },
      500,
      request,
    );
  }

  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) {
    return jsonResponse({ error: { message: "Pedido grande demais." } }, 413, request);
  }

  const outgoing = withThoughtSignatures(withLightReasoning(body));
  // Córtex: the free Gemini models get "high demand" (503) and per-model quota (429) spikes. Try the
  // configured model, then lighter siblings, with a short pause, before giving up.
  // Córtex: after the main Gemini model, Inferway's free Qwen (when its key is set) answers before the
  // weaker Gemini Flash-Lite.
  type Target = { url: string; key: string; model: string; inferway: boolean };
  const gemini = (model: string): Target => ({ url: `${GEMINI_BASE}/chat/completions`, key, model, inferway: false });
  const [main, ...rest] = [...new Set([resolveModel(env), ...FALLBACK_MODELS])].map(gemini);
  const inferway: Target[] = inferwayKey ? [{ url: `${INFERWAY_BASE}/chat/completions`, key: inferwayKey, model: resolveInferwayModel(env), inferway: true }] : [];
  // "X-Cortex-Provider: inferway" (set from the site via localStorage "cortex.ai.provider") tests Inferway alone.
  const onlyInferway = inferway.length > 0 && request.headers.get("X-Cortex-Provider") === "inferway";
  const targets = key && !onlyInferway ? [main, ...inferway, ...rest] : inferway;
  let plainBody: string | null = null;
  const callGemini = async (): Promise<Response> => {
    let last: Response | null = null;
    for (let attempt = 0; attempt < targets.length; attempt++) {
      if (attempt > 0 && !targets[attempt].inferway) await new Promise((resolve) => setTimeout(resolve, 800 * attempt));
      const target = targets[attempt];
      const lastTry = attempt === targets.length - 1;
      let response: Response;
      try {
        const sent = target.inferway ? (plainBody ??= withoutGeminiExtras(outgoing)) : outgoing;
        response = await fetch(target.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${target.key}` },
          body: rewriteModel(sent, target.model),
          signal: AbortSignal.timeout(attempt === 0 ? TIMEOUT_MS : FALLBACK_TIMEOUT_MS),
        });
      } catch (error) {
        // Timed out or dropped: a lighter model usually answers.
        if (lastTry) throw error;
        continue;
      }
      // 404: that model id is not served (renamed or retired) — try the next one.
      const skip = RETRYABLE.has(response.status) || response.status === 404 || (target.inferway && INFERWAY_SKIP.has(response.status));
      if (response.ok || !skip || lastTry) return response;
      last = response;
      await response.body?.cancel().catch(() => undefined);
    }
    return last!;
  };

  // Streaming replies (SSE) already send bytes early; pass them straight through.
  if (/"stream"\s*:\s*true/.test(body)) {
    let upstream: Response;
    try {
      upstream = await callGemini();
    } catch {
      return jsonResponse({ error: { message: "Não foi possível falar com o Gemini." } }, 502, request);
    }
    if (!upstream.ok) {
      return jsonResponse(upstreamError(upstream.status, await upstream.text()), upstream.status, request);
    }
    const headers = new Headers(corsHeaders(request));
    headers.set("Content-Type", upstream.headers.get("Content-Type") ?? "text/event-stream");
    return new Response(upstream.body, { status: upstream.status, headers });
  }

  // JSON replies: answer at once and trickle whitespace (valid before JSON) until Gemini is done,
  // so the phone's browser sees a live connection. Errors arrive as {"error":{message,code}}
  // inside the 200, because the status line is already sent.
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const work = (async () => {
    const keepAlive = setInterval(() => { void writer.write(encoder.encode(" ")).catch(() => undefined); }, KEEP_ALIVE_MS);
    try {
      await writer.write(encoder.encode(" "));
      let upstream: Response;
      try {
        upstream = await callGemini();
      } catch {
        clearInterval(keepAlive);
        await writer.write(encoder.encode(JSON.stringify({ error: { message: "A IA demorou demais para responder. Tente de novo.", code: 504 } })));
        return;
      }
      clearInterval(keepAlive);
      if (!upstream.ok || !upstream.body) {
        await writer.write(encoder.encode(JSON.stringify(upstreamError(upstream.status, await upstream.text()))));
        return;
      }
      // Copy chunk by chunk: no decoding or parsing, which keeps this inside the CPU budget.
      const reader = upstream.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
      }
    } finally {
      clearInterval(keepAlive);
      await writer.close().catch(() => undefined);
    }
  })();
  // Called on the context object: a detached waitUntil throws "Illegal invocation" in Workers.
  context.waitUntil?.(work);

  const headers = new Headers(corsHeaders(request));
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Cortex-Keepalive", "1");
  return new Response(readable, { status: 200, headers });
};
