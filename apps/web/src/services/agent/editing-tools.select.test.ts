import { describe, expect, it } from "vitest";
import { editingToolDefs, selectEditingTools } from "./editing-tools";

const names = (request?: string) => (editingToolDefs("openai", request) as Array<{ function: { name: string } }>).map((d) => d.function.name);
const size = (request?: string) => JSON.stringify(editingToolDefs("openai", request)).length;

describe("Córtex: tools sent per chat request", () => {
  it("sends only the core tools for caption and cut requests", () => {
    const tools = names("Remover todas as legendas");
    expect(tools).toEqual(expect.arrayContaining(["list_subtitles", "remove_subtitles", "split_clip", "trim_clip"]));
    expect(tools).not.toContain("add_video_effect");
    expect(tools).not.toContain("add_audio_effect");
    expect(size("Remover todas as legendas")).toBeLessThan(size() / 2);
  });

  it("adds the group a request names, with or without accents", () => {
    expect(names("coloca um efeito preto e branco")).toContain("add_video_effect");
    expect(names("tira o ruído da voz")).toContain("add_audio_effect");
    expect(names("põe uma transição entre as cenas")).toContain("add_transition");
    expect(names("dá um zoom no rosto dela")).toContain("set_clip_keyframes");
    expect(names("aumenta o brilho")).not.toContain("add_transition");
  });

  it("sends every tool when the request is vague", () => {
    expect(selectEditingTools("deixa do jeito que achar melhor")).toBeNull();
    expect(names("faz o que achar melhor")).toEqual(names());
  });
});
