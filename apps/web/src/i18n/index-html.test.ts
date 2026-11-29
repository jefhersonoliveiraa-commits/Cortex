import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("index.html", () => {
  const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
  it("keeps the browser translator away without hiding the page from the Córtex translator", () => {
    expect(html).toContain('<meta name="google" content="notranslate" />');
    expect(html).toMatch(/<body[^>]*class="notranslate"/);
    // translate="no" on <html>/<body> would make the built-in PT-BR translator skip the whole app.
    expect(html).not.toMatch(/<(html|body)[^>]*translate="no"/);
  });
});
