import { describe, expect, it } from "vitest";
import {
  DEFAULT_COUNTRY_LOCALE_PRESETS,
  getLanguageConfig,
} from "./localization";

describe("localization presets", () => {
  it("ships the Japanese market preset required by the production plan", () => {
    const japanese = getLanguageConfig("ja");
    expect(japanese.code).toBe("ja");
    expect(japanese.nativeName).toBe("日本語");
    expect(japanese.maxTitleChars).toBeGreaterThan(0);
  });

  it("keeps Chinese, English, Japanese and German in the selector catalog", () => {
    const codes = DEFAULT_COUNTRY_LOCALE_PRESETS.map((item) => item.code);
    expect(codes).toEqual(expect.arrayContaining(["zh", "en", "ja", "de"]));
  });
});
