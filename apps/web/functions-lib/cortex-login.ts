/**
 * Córtex: one shared login (user + password) for the whole site. No sign-up exists.
 *
 * Turned on by two Cloudflare secrets: CORTEX_LOGIN_USER and CORTEX_LOGIN_PASSWORD.
 * Without them the site stays open, so it never locks anyone out by accident.
 *
 * The session is an HttpOnly cookie "<expiry>.<signature>", signed with HMAC-SHA-256 using a
 * key derived from the user and password: changing the password signs everyone out.
 */

export interface LoginEnv {
  CORTEX_LOGIN_USER?: string;
  CORTEX_LOGIN_PASSWORD?: string;
}

export const SESSION_COOKIE = "cortex_sessao";
export const SESSION_DAYS = 180;

export function loginEnabled(env: LoginEnv): boolean {
  return !!env.CORTEX_LOGIN_USER?.trim() && !!env.CORTEX_LOGIN_PASSWORD;
}

const encoder = new TextEncoder();

async function hmacKey(env: LoginEnv): Promise<CryptoKey> {
  const material = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`cortex-session:${env.CORTEX_LOGIN_USER?.trim()}:${env.CORTEX_LOGIN_PASSWORD}`),
  );
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const toHex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

const fromHex = (hex: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[0-9a-f]+$/.test(hex) || hex.length % 2) return null;
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export async function createSession(env: LoginEnv, now = Date.now()): Promise<string> {
  const expires = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(env), encoder.encode(String(expires)));
  return `${expires}.${toHex(signature)}`;
}

export async function verifySession(env: LoginEnv, token: string | null | undefined, now = Date.now()): Promise<boolean> {
  if (!token) return false;
  const [expires, hex] = token.split(".");
  if (!/^\d+$/.test(expires ?? "") || Number(expires) * 1000 < now) return false;
  const signature = fromHex(hex ?? "");
  if (!signature) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(env), signature, encoder.encode(expires));
}

/** Constant-time comparison of the typed credentials (hashing equalizes the lengths). */
export async function credentialsMatch(env: LoginEnv, user: string, password: string): Promise<boolean> {
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  const [a, b, c, d] = await Promise.all([
    digest(user.trim().toLowerCase()),
    digest((env.CORTEX_LOGIN_USER ?? "").trim().toLowerCase()),
    digest(password),
    digest(env.CORTEX_LOGIN_PASSWORD ?? ""),
  ]);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ^ b[i]) | (c[i] ^ d[i]);
  return diff === 0;
}

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearedSessionCookie = `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** The login page: self-contained HTML, sized for a phone first. */
export function loginPage(options: { error?: string; user?: string; next?: string } = {}): string {
  const error = options.error
    ? `<p class="erro" role="alert">${escapeHtml(options.error)}</p>`
    : "";
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#141519">
<meta name="robots" content="noindex">
<title>Entrar · Córtex</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
  :root { color-scheme: dark; --violeta: #8c6eff; --texto: #eceef2; --texto-2: #a9adb6; --linha: #2f3138; --campo: #1d1f24; }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin: 0; display: grid; place-items: center; padding: max(24px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom));
    background: radial-gradient(120% 70% at 50% 0%, #221c3d 0%, #141519 62%); color: var(--texto);
    font: 16px/1.5 Inter, -apple-system, "Segoe UI", Roboto, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  ::selection { background: rgb(140 110 255 / .45); }
  main { width: 100%; max-width: 360px; }
  .marca { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
  .marca img { width: 44px; height: 44px; border-radius: 12px; }
  h1 { margin: 0; font-size: 26px; line-height: 1.15; letter-spacing: -0.02em; font-weight: 700; }
  .sub { margin: 4px 0 0; color: var(--texto-2); font-size: 14px; }
  form { display: grid; gap: 16px; }
  label { display: grid; gap: 6px; font-size: 14px; font-weight: 600; color: var(--texto-2); }
  input { width: 100%; height: 52px; padding: 0 16px; border-radius: 14px; border: 1px solid var(--linha); background: var(--campo);
    color: var(--texto); font: inherit; font-size: 16px; caret-color: var(--violeta); transition: border-color 160ms ease, box-shadow 160ms ease; }
  input:focus { outline: none; border-color: var(--violeta); box-shadow: 0 0 0 3px rgb(140 110 255 / .28); }
  button { height: 54px; margin-top: 4px; border: 0; border-radius: 14px; background: var(--violeta); color: #fff; font: inherit;
    font-size: 16px; font-weight: 650; cursor: pointer; transition: transform 160ms cubic-bezier(.23,1,.32,1), background-color 160ms ease; }
  button:active { transform: scale(.97); }
  button:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
  @media (hover: hover) and (pointer: fine) { button:hover { background: #7d5cff; } }
  .erro { margin: 0; padding: 12px 14px; border-radius: 12px; background: rgb(240 107 107 / .14); color: #ffb9b9; font-size: 14px; }
  .nota { margin: 22px 0 0; color: var(--texto-2); font-size: 13px; text-align: center; }
  @media (prefers-reduced-motion: reduce) { input, button { transition: none; } }
</style>
</head>
<body>
<main>
  <div class="marca">
    <img src="/icons/icon-192.png" alt="" width="44" height="44">
    <div>
      <h1>Córtex</h1>
      <p class="sub">Seu editor de vídeo com IA</p>
    </div>
  </div>
  <form method="post" action="/entrar">
    ${error}
    <input type="hidden" name="next" value="${escapeHtml(options.next ?? "/")}">
    <label>Usuário
      <input name="usuario" autocomplete="username" autocapitalize="none" spellcheck="false" required value="${escapeHtml(options.user ?? "")}" ${options.user ? "" : "autofocus"}>
    </label>
    <label>Senha
      <input name="senha" type="password" autocomplete="current-password" required ${options.user ? "autofocus" : ""}>
    </label>
    <button type="submit">Entrar</button>
  </form>
  <p class="nota">O acesso fica salvo neste aparelho por 6 meses.</p>
</main>
</body>
</html>`;
}
