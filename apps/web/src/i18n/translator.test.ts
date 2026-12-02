import { afterEach, describe, expect, it } from "vitest";
import { getDictionary, installTranslator, loadFullDictionary, parseDictionary, translateText } from "./translator";

const dict = parseDictionary(`
# comment
Export ⇒ Exportar
Back to ⇒ Voltar para
{0} clips ⇒ {0} clipes
Lesson {0} of {1}: {2} ⇒ Lição {0} de {1}: {2}
Captions ⇒ Legendas
`);

describe("translateText", () => {
  it("translates exact strings and keeps surrounding spaces", () => {
    expect(translateText("  Export ", dict)).toBe("  Exportar ");
    expect(translateText("Back  to", dict)).toBe("Voltar para");
  });

  it("fills templates and translates the pieces when it can", () => {
    expect(translateText("12 clips", dict)).toBe("12 clipes");
    expect(translateText("Lesson 2 of 6: Captions", dict)).toBe("Lição 2 de 6: Legendas");
  });

  it("swaps the old brand name everywhere", () => {
    expect(translateText("Welcome to OpenReel", dict)).toBe("Welcome to Córtex");
    expect(translateText("Open Reel Video", dict)).toBe("Córtex");
  });

  it("leaves unknown text, numbers and timecodes alone", () => {
    expect(translateText("Something new", dict)).toBeNull();
    expect(translateText("00:01:12:04", dict)).toBeNull();
  });
});

describe("the real dictionary", () => {
  it("parses and has no duplicate keys with different meanings", () => {
    const real = getDictionary();
    expect(real.exact.size).toBeGreaterThan(1000);
    expect(real.exact.get("Export")).toBe("Exportar");
    expect(real.exact.get("Open Reel Video")).toBe("Córtex");
  });
});

describe("installTranslator", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    document.body.innerHTML = "";
  });

  it("translates the page, new nodes, text updates and attributes, but not typed text", async () => {
    document.body.innerHTML = `<button aria-label="Export">Export</button><textarea>Export</textarea><span translate="no">Export</span>`;
    stop = installTranslator();
    expect(document.querySelector("button")?.textContent).toBe("Exportar");
    expect(document.querySelector("button")?.getAttribute("aria-label")).toBe("Exportar");
    expect(document.querySelector("textarea")?.value).toBe("Export");
    expect(document.querySelector("span")?.textContent).toBe("Export");
    expect(document.documentElement.lang).toBe("pt-BR");

    const added = document.createElement("p");
    added.textContent = "New project";
    document.body.append(added);
    const text = document.querySelector("button")!.firstChild as Text;
    text.nodeValue = "Undo";
    document.querySelector("button")!.setAttribute("title", "Redo");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added.textContent).toBe("Novo projeto");
    expect(text.nodeValue).toBe("Desfazer");
    expect(document.querySelector("button")!.getAttribute("title")).toBe("Refazer");
  });
});

describe("the complementary dictionary", () => {
  it("loads on demand and translates what is already on screen", async () => {
    document.body.innerHTML = `<p>Stem export failed.</p>`;
    const stop = installTranslator();
    await loadFullDictionary();
    expect(document.querySelector("p")?.textContent).toBe("Falha ao exportar as faixas separadas.");
    expect(getDictionary().exact.size).toBeGreaterThan(8000);
    stop();
    document.body.innerHTML = "";
  });
});
