import { describe, expect, it } from "vitest";
import { captionStyleFor, normalizeStyle } from "./style";
import { scaleCaptionStyleToFrame } from "../../components/editor/inspector/useAutoCaptions";
import { friendlyTranscriptionError } from "../../workers/cloud-transcribe";
import { parseDictionary, translateText } from "../../i18n/translator";

describe("Córtex round 2 fixes", () => {
  it("sizes auto-edit captions for a phone frame and scales with the frame width", () => {
    const style = normalizeStyle({});
    const vertical = captionStyleFor(style, 1080).style;
    expect(vertical.fontSize).toBeGreaterThanOrEqual(70);
    expect(captionStyleFor(style, 720).style.fontSize).toBe(Math.round((vertical.fontSize ?? 0) * 720 / 1080));
  });
  it("scales Legendas presets by the frame's short side", () => {
    const scaled = scaleCaptionStyleToFrame({ fontSize: 24, strokeWidth: 2, color: "#fff" }, { width: 1080, height: 1920 });
    expect(scaled.fontSize).toBe(62);
    expect(scaled.strokeWidth).toBe(5);
    expect(scaled.color).toBe("#fff");
    expect(scaleCaptionStyleToFrame({ fontSize: 24 }, { width: 1920, height: 1080 }).fontSize).toBe(62);
  });
  it("explains transcription failures without HTTP codes", () => {
    for (const status of [401, 404, 413, 429, 500, 418]) expect(friendlyTranscriptionError(status)).not.toMatch(/HTTP|\d{3}/);
  });
  it("never half-translates a template around a bare English noun", () => {
    const dict = parseDictionary("Add {0} ⇒ Adicionar {0}\nAdd captions ⇒ Adicionar legendas");
    expect(translateText("Add captions", dict)).toBe("Adicionar legendas");
    expect(translateText("Add transition", dict)).toBeNull();
    expect(translateText("Add Ambient Pad", dict)).toBe("Adicionar Ambient Pad");
  });
});
