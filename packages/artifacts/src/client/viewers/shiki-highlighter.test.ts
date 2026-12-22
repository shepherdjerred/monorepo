import { describe, expect, it } from "vitest";
import {
  highlightCode,
  normalizeLanguage,
  previewLanguageForFile,
} from "./shiki-highlighter.ts";

describe("shiki-highlighter", () => {
  it("normalizes common language aliases and falls back cleanly", () => {
    expect(normalizeLanguage("ts")).toBe("typescript");
    expect(normalizeLanguage("language-tsx")).toBe("tsx");
    expect(normalizeLanguage("yml")).toBe("yaml");
    expect(normalizeLanguage("mmd")).toBe("mermaid");
    expect(normalizeLanguage("typ")).toBe("typst");
    expect(normalizeLanguage("text")).toBeNull();
    expect(normalizeLanguage("nonexistent-lang-xyz")).toBeNull();
  });

  it("detects previewable source/text files and excludes binaries", () => {
    expect(
      previewLanguageForFile("src/app.ts", "application/octet-stream"),
    ).toBe("typescript");
    expect(
      previewLanguageForFile("Dockerfile", "application/octet-stream"),
    ).toBe("docker");
    expect(previewLanguageForFile("notes.txt", "text/plain")).toBeNull();
    expect(
      previewLanguageForFile("archive.zip", "application/zip"),
    ).toBeUndefined();
    expect(previewLanguageForFile("photo.png", "image/png")).toBeUndefined();
  });

  it("highlights TypeScript using the JS regex engine and console-ui token classes", async () => {
    const lines = await highlightCode(
      'const count = 42; // answer\nrun("ok");',
      "ts",
    );
    expect(lines).toHaveLength(2);
    const firstClasses = lines[0]?.spans
      .map((s) => s.tokenClass)
      .filter(Boolean);
    expect(firstClasses).toContain("ar-tok-kw");
    expect(firstClasses).toContain("ar-tok-num");
    expect(firstClasses).toContain("ar-tok-com");
    const secondClasses = lines[1]?.spans
      .map((s) => s.tokenClass)
      .filter(Boolean);
    expect(secondClasses).toContain("ar-tok-fn");
    expect(secondClasses).toContain("ar-tok-str");
  });
});
