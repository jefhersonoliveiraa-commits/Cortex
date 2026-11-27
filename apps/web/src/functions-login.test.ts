/** Córtex: the shared login that protects the whole site. */
import { describe, expect, it } from "vitest";
import { onRequest, safeNext } from "../functions/_middleware";
import { createSession, verifySession, SESSION_COOKIE } from "../functions-lib/cortex-login";

const SITE = "https://cortex-dgs.pages.dev";
const env = { CORTEX_LOGIN_USER: "Casal", CORTEX_LOGIN_PASSWORD: "senha-forte-123" };
const ok = () => Promise.resolve(new Response("app"));

const run = (request: Request, e: Record<string, string> = env) => onRequest({ request, env: e, next: ok });
const login = (user: string, password: string, next = "/") =>
  new Request(`${SITE}/entrar`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ usuario: user, senha: password, next }).toString(),
  });

describe("login", () => {
  it("leaves the site open until the secrets are set", async () => {
    expect(await (await run(new Request(`${SITE}/`), {})).text()).toBe("app");
  });

  it("sends visitors to the login page and keeps where they were going", async () => {
    const res = await run(new Request(`${SITE}/editor`, { headers: { Accept: "text/html" } }));
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(`${SITE}/entrar?next=%2Feditor`);
    const page = await run(new Request(`${SITE}/entrar`));
    const body = await page.text();
    expect(body).toContain("Usuário");
    expect(body).not.toMatch(/criar conta|cadastr/i);
  });

  it("blocks the AI endpoints without a session", async () => {
    const res = await run(new Request(`${SITE}/api/ai/chat/completions`, { method: "POST" }));
    expect(res.status).toBe(401);
  });

  it("signs in with the shared account (user is case-insensitive) and opens the app", async () => {
    const wrong = await run(login("casal", "errada"));
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain("Usuário ou senha incorretos.");
    const good = await run(login(" CASAL ", "senha-forte-123", "/editor"));
    expect(good.status).toBe(303);
    expect(good.headers.get("Location")).toBe("/editor");
    const cookie = good.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly; Secure/);
    const token = cookie.split(";")[0];
    const app = await run(new Request(`${SITE}/api/ai/models`, { headers: { Cookie: token } }));
    expect(await app.text()).toBe("app");
  });

  it("signs everyone out when the password changes, and sessions expire", async () => {
    const token = await createSession(env);
    expect(await verifySession(env, token)).toBe(true);
    expect(await verifySession({ ...env, CORTEX_LOGIN_PASSWORD: "nova" }, token)).toBe(false);
    expect(await verifySession(env, token, Date.now() + 200 * 86400_000)).toBe(false);
    expect(await verifySession(env, "123.abc")).toBe(false);
    const res = await run(new Request(`${SITE}/`, { headers: { Cookie: `${SESSION_COOKIE}=${token.replace(/.$/, (c) => (c === "0" ? "1" : "0"))}`, Accept: "text/html" } }));
    expect(res.status).toBe(302);
  });

  it("never redirects off the site", () => {
    expect(safeNext("//evil.com")).toBe("/");
    expect(safeNext("https://evil.com")).toBe("/");
    expect(safeNext("/entrar")).toBe("/");
    expect(safeNext("/editor?x=1")).toBe("/editor?x=1");
  });

  it("lets the login page load its icon", async () => {
    expect(await (await run(new Request(`${SITE}/icons/icon-192.png`))).text()).toBe("app");
  });
});
