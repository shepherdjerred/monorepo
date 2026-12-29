import { describe, expect, test } from "vitest";
import {
  formatScratchBytes,
  isMarkdownScratchFile,
  pickDefaultScratchPath,
  type ScratchFileSummary,
} from "#src/features/workbench/scratch-files-helpers.ts";

function file(
  relativePath: string,
  updatedAt: string,
  isBinary = false,
): ScratchFileSummary {
  const parts = relativePath.split("/");
  return {
    relativePath,
    name: parts.at(-1) ?? relativePath,
    sizeBytes: 128,
    updatedAt,
    isBinary,
  };
}

describe("pickDefaultScratchPath", () => {
  test("returns null for empty list", () => {
    expect(pickDefaultScratchPath([])).toBeNull();
  });

  test("honors initialPath when present", () => {
    const files = [
      file("plan.md", "2026-12-29T04:00:00.000Z"),
      file("scripts/run.ts", "2026-12-29T04:10:00.000Z"),
    ];
    expect(pickDefaultScratchPath(files, "scripts/run.ts")).toBe(
      "scripts/run.ts",
    );
  });

  test("prefers plan.md over TODO.md and newer files when initialPath is absent", () => {
    const files = [
      file("notes.txt", "2026-12-29T05:00:00.000Z"),
      file("TODO.md", "2026-12-29T04:30:00.000Z"),
      file("plan.md", "2026-12-29T04:00:00.000Z"),
    ];
    expect(pickDefaultScratchPath(files)).toBe("plan.md");
  });

  test("falls back to TODO.md when plan.md is absent", () => {
    const files = [
      file("notes.txt", "2026-12-29T05:00:00.000Z"),
      file("TODO.md", "2026-12-29T04:00:00.000Z"),
    ];
    expect(pickDefaultScratchPath(files)).toBe("TODO.md");
  });

  test("picks newest non-binary file when neither plan.md nor TODO.md exists", () => {
    const files = [
      file("chart.png", "2026-12-29T06:00:00.000Z", true),
      file("older.json", "2026-12-29T04:00:00.000Z"),
      file("scripts/check.py", "2026-12-29T05:00:00.000Z"),
    ];
    expect(pickDefaultScratchPath(files)).toBe("scripts/check.py");
  });

  test("falls back to newest binary file when all files are binary", () => {
    const files = [
      file("a.png", "2026-12-29T04:00:00.000Z", true),
      file("b.pdf", "2026-12-29T05:00:00.000Z", true),
    ];
    expect(pickDefaultScratchPath(files)).toBe("b.pdf");
  });
});

describe("scratch file formatting helpers", () => {
  test("detects markdown extensions case-insensitively", () => {
    expect(isMarkdownScratchFile("plan.md")).toBe(true);
    expect(isMarkdownScratchFile("docs/NOTES.MARKDOWN")).toBe(true);
    expect(isMarkdownScratchFile("script.ts")).toBe(false);
  });

  test("formats byte sizes cleanly", () => {
    expect(formatScratchBytes(0)).toBe("0 B");
    expect(formatScratchBytes(512)).toBe("512 B");
    expect(formatScratchBytes(2048)).toBe("2.0 KB");
    expect(formatScratchBytes(2 * 1_048_576)).toBe("2.0 MB");
  });
});
