import { makeClientFromSend, withRetry, LLMHttpError, parseRetryAfterMs, type LLMClient } from "@openreel/agent/llm";
import { isOllamaEndpoint, OLLAMA_ORIGINS_HINT } from "../ai-models";
import type { AIProvider } from "../../stores/ai-connection-store";

interface DirectConnection { provider: AIProvider; baseUrl: string; model: string; apiKey: string; signal?: AbortSignal }
export function validateAIEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl.trim());
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) throw new Error("Use an HTTPS base URL, or HTTP on localhost, without credentials, query parameters or fragments.");
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|messages)\/?$/, "");
  return url.href.replace(/\/+$/, "");
}
/** Córtex: the site's own /api/ai endpoint may need the access cookie; third parties never get it. */
/** Córtex: lets a test pin the site's AI to one provider (localStorage "cortex.ai.provider" = "inferway"). */
function cortexProviderHeader(baseUrl: string): Record<string, string> {
  try {
    const pinned = sameOrigin(baseUrl) ? window.localStorage.getItem("cortex.ai.provider") : null;
    return pinned === "inferway" ? { "X-Cortex-Provider": pinned } : {};
  } catch {
    return {};
  }
}
function sameOrigin(baseUrl: string): boolean {
  try {
    return typeof window !== "undefined" && new URL(baseUrl).origin === window.location.origin;
  } catch {
    return false;
  }
}
export function makeDirectBYOKClient(options: DirectConnection): LLMClient {
  const baseUrl = validateAIEndpoint(options.baseUrl);
  if (!options.model.trim()) throw new Error("Enter a model ID that supports tools.");
  if (options.apiKey && /[\r\n]/.test(options.apiKey)) throw new Error("Invalid API key.");
  const provider = options.provider === "anthropic" ? "anthropic" : "openai";
  const send = withRetry(async (body: unknown) => {
    options.signal?.throwIfAborted();
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${provider === "anthropic" ? "/messages" : "/chat/completions"}`, { method: "POST", redirect: "error", credentials: sameOrigin(baseUrl) ? "same-origin" : "omit", headers: { "Content-Type": "application/json", ...cortexProviderHeader(baseUrl), ...(provider === "anthropic" ? { "x-api-key": options.apiKey, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" } : options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {}) }, body: JSON.stringify(body), signal: options.signal });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (isOllamaEndpoint(baseUrl)) throw new Error(OLLAMA_ORIGINS_HINT);
      if (sameOrigin(baseUrl)) throw new Error("A conexão com a IA do Córtex caiu. Confira a internet e tente de novo.");
      throw new Error("The model endpoint could not be reached. Check its URL and browser CORS support. No proxy or security bypass is used.");
    }
    // Never include upstream response bodies: providers can echo credentials.
    if (!res.ok) throw new LLMHttpError(`Model endpoint returned HTTP ${res.status}. Check the key, model ID and provider settings.`, res.status, parseRetryAfterMs(res.headers.get("retry-after")));
    let raw: unknown;
    try { raw = await res.json(); } catch { throw new Error("The endpoint returned invalid JSON. Check the API adapter and endpoint."); }
    // Córtex's own endpoint answers 200 at once (to keep phones connected) and reports a
    // late Gemini failure as {"error":{message,code}}; surface it like an HTTP error.
    if (raw && typeof raw === "object" && !("choices" in raw) && "error" in raw) {
      const error = (raw as { error?: { message?: unknown; code?: unknown } }).error;
      const code = typeof error?.code === "number" ? error.code : 502;
      throw new LLMHttpError(typeof error?.message === "string" && error.message ? error.message : `A IA respondeu com erro ${code}.`, code);
    }
    if (!raw || typeof raw !== "object" || (provider === "openai" && !("choices" in raw)) || (provider === "anthropic" && !("content" in raw))) throw new Error("The endpoint returned an unsupported response. Choose the correct API adapter and a tool-capable model.");
    return raw;
  }, { signal: options.signal, retries: 2 });
  // Córtex: Gemini counts its thinking in the output limit, so 4096 cut long answers (a request over a
  // 20-minute timeline with hundreds of clips) before the edit was written. Gemini Flash allows 65k.
  return makeClientFromSend({ provider, model: options.model.trim(), maxTokens: sameOrigin(baseUrl) ? 16384 : 4096, send });
}
