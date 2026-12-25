import { afterEach, describe, expect, it, vi } from "vitest";
import {
  highlightCode,
  normalizeLanguage,
  previewLanguageForFile,
} from "./shiki-highlighter.ts";

describe("shiki-highlighter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it("highlights whole lines however slow the device is", async () => {
    // Every clock reading is a minute later, so any per-line time limit is hit.
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 60_000));
    const lines = await highlightCode(
      'const count = 42; // answer\nrun("ok");',
      "ts",
    );
    const classOf = (line: number, content: string): string | undefined =>
      lines[line]?.spans.find((span) => span.content.trim() === content)
        ?.tokenClass;
    expect(classOf(0, "const")).toBe("ar-tok-kw");
    expect(classOf(0, "42")).toBe("ar-tok-num");
    expect(classOf(0, "// answer")).toBe("ar-tok-com");
    expect(classOf(1, "run")).toBe("ar-tok-fn");
  });

  it("shows an overlong line as plain text and highlights the lines around it", async () => {
    const overlong = `const a = "${"x".repeat(5000)}";`;
    const lines = await highlightCode(
      `const before = 1;\n${overlong}\nconst after = 2;`,
      "ts",
    );
    expect(lines[1]?.spans.map((span) => span.content)).toEqual([overlong]);
    expect(lines[1]?.spans[0]?.tokenClass).toBeUndefined();
    expect(lines[0]?.spans[0]?.tokenClass).toBe("ar-tok-kw");
    expect(lines[2]?.spans[0]?.tokenClass).toBe("ar-tok-kw");
  });
});
