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
 */
import { checkAccess, corsHeaders, jsonResponse, type CortexEnv } from "../../../functions-lib/cortex-access";

interface Env extends CortexEnv {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

interface Context {
  request: Request;
  env: Env;
  params: { path?: string | string[] };
}

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
const DEFAULT_MODEL = "gemini-flash-latest";
const PUBLIC_MODEL = "cortex";
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 120_000;

export function resolveModel(env: Env): string {
  const configured = env.GEMINI_MODEL?.trim();
  return configured && /^[\w.-]+$/.test(configured) ? configured : DEFAULT_MODEL;
}

/**
 * Swap the public model id for the configured Gemini model without parsing the (large,
 * tool-heavy) request body, which keeps this inside the free plan's CPU budget.
 */
export function rewriteModel(body: string, model: string): string {
  return body.replace(/"model"\s*:\s*"[^"]*"/, `"model":"${model}"`);
}

export const onRequest = async ({ request, env, params }: Context): Promise<Response> => {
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

  const key = env.GEMINI_API_KEY?.trim();
  if (!key) {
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

  let upstream: Response;
  try {
    upstream = await fetch(`${GEMINI_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: rewriteModel(body, resolveModel(env)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return jsonResponse({ error: { message: "Não foi possível falar com o Gemini." } }, 502, request);
  }

  const headers = new Headers(corsHeaders(request));
  headers.set("Content-Type", upstream.headers.get("Content-Type") ?? "application/json");
  const retryAfter = upstream.headers.get("Retry-After");
  if (retryAfter) headers.set("Retry-After", retryAfter);
  return new Response(upstream.body, { status: upstream.status, headers });
};
