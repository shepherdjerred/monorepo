import { describe, expect, test } from "vitest";
import {
  detectUnicodeObfuscation,
  normalizeObfuscatedText,
} from "./unicode-detector.ts";

describe("unicode-detector", () => {
  test("passes clean ASCII and pure non-Latin text without flags", () => {
    const report = detectUnicodeObfuscation({
      fromAddress: "Alice Example <alice@example.org>",
      subject: "Quick question about your blog post",
      excerptText: "Hello! Loved the article. Привет мир.",
    });

    expect(report.hasObfuscation).toBe(false);
    expect(report.flags).toEqual([]);
    expect(report.normalizedSubject).toBe(
      "Quick question about your blog post",
    );
  });

  test("detects variation selectors and strips them on normalization", () => {
    const rawSubject = `Free\u{FE00}\u{FE0F} crypto\u{E0100} offer`;
    const report = detectUnicodeObfuscation({
      fromAddress: "sender@example.com",
      subject: rawSubject,
      excerptText: "Check this out",
    });

    expect(report.hasObfuscation).toBe(true);
    expect(report.flags).toContain("variation_selectors");
    expect(report.normalizedSubject).toBe("Free crypto offer");
  });

  test("detects Unicode Tag characters (U+E0000..U+E007F) and strips them", () => {
    const hiddenTags = "\u{E0049}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065}";
    const report = detectUnicodeObfuscation({
      fromAddress: "promo@example.com",
      subject: `Hello${hiddenTags} world`,
      excerptText: "",
    });

    expect(report.hasObfuscation).toBe(true);
    expect(report.flags).toContain("unicode_tags");
    expect(report.normalizedSubject).toBe("Hello world");
  });

  test("detects bidi overrides and reverses RLO hidden text during normalization", () => {
    // RLO reverses "moc.live" visually to "evil.com"
    const rawSubject = `Verify at \u{202E}moc.live\u{202C} now`;
    const report = detectUnicodeObfuscation({
      fromAddress: "alerts@example.net",
      subject: rawSubject,
      excerptText: null,
    });

    expect(report.hasObfuscation).toBe(true);
    expect(report.flags).toContain("bidi_overrides");
    expect(report.normalizedSubject).toBe("Verify at evil.com now");
  });

  test("flags excessive invisible joiners only when >= 3 occurrences", () => {
    const twoJoiners = detectUnicodeObfuscation({
      fromAddress: "a@example.com",
      subject: "Hello\u{200B}world\u{200C}",
      excerptText: "normal body",
    });
    expect(twoJoiners.flags).not.toContain("excessive_invisible_joiners");

    const threeJoiners = detectUnicodeObfuscation({
      fromAddress: "a@example.com",
      subject: "H\u{200B}e\u{200C}l\u{200D}l\u{2060}o",
      excerptText: "\u{FEFF}hidden",
    });
    expect(threeJoiners.hasObfuscation).toBe(true);
    expect(threeJoiners.flags).toContain("excessive_invisible_joiners");
    expect(threeJoiners.normalizedSubject).toBe("Hello");
    expect(threeJoiners.normalizedExcerptText).toBe("hidden");
  });

  test("detects mixed-script confusables (Latin + Cyrillic/Greek/Armenian) and folds homoglyphs", () => {
    // Cyrillic 'а' (\u{0430}) and 'о' (\u{043E}) mixed into Latin words
    const report = detectUnicodeObfuscation({
      fromAddress: "supp\u{043E}rt@p\u{0430}ypal.example",
      subject: "Verify \u{0430}ccount",
      excerptText: "Click here",
    });

    expect(report.hasObfuscation).toBe(true);
    expect(report.flags).toContain("mixed_script_confusables");
    expect(report.normalizedFromAddress).toBe("support@paypal.example");
    expect(report.normalizedSubject).toBe("Verify account");
  });

  test("normalizeObfuscatedText handles RLI/PDI and preserves pure non-Latin words", () => {
    const normalized = normalizeObfuscatedText(
      "Привет \u{2067}maps\u{2069} \u{200B}\u{200C}\u{200D}test",
    );
    expect(normalized).toBe("Привет spam test");
  });
});
