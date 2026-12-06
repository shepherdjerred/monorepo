import { describe, expect, test } from "vitest";
import {
  changedLineRanges,
  diffInlineWords,
  diffLines,
  type DiffLine,
} from "./doc-diff.ts";
import { groupHunks } from "./doc-diff-hunks.ts";

function reconstructBefore(lines: readonly DiffLine[]): string[] {
  return lines.filter((line) => line.kind !== "add").map((line) => line.text);
}

function reconstructAfter(lines: readonly DiffLine[]): string[] {
  return lines
    .filter((line) => line.kind !== "remove")
    .map((line) => line.text);
}

describe("diffLines", () => {
  test("handles empty strings cleanly", () => {
    expect(diffLines("", "")).toEqual([]);
    expect(diffLines("", "alpha\nbeta")).toEqual([
      { kind: "add", text: "alpha", oldLine: null, newLine: 1 },
      { kind: "add", text: "beta", oldLine: null, newLine: 2 },
    ]);
    expect(diffLines("alpha\nbeta", "")).toEqual([
      { kind: "remove", text: "alpha", oldLine: 1, newLine: null },
      { kind: "remove", text: "beta", oldLine: 2, newLine: null },
    ]);
  });

  test("returns all context lines for identical documents", () => {
    const doc = "# Title\n\nParagraph one.\n";
    expect(diffLines(doc, doc)).toEqual([
      { kind: "context", text: "# Title", oldLine: 1, newLine: 1 },
      { kind: "context", text: "", oldLine: 2, newLine: 2 },
      { kind: "context", text: "Paragraph one.", oldLine: 3, newLine: 3 },
    ]);
  });

  test("normalizes CRLF and CR line endings", () => {
    const before = "line 1\r\nline 2\r\nline 3\r\n";
    const after = "line 1\nline 2\rline 3\n";
    const result = diffLines(before, after);
    expect(result.every((line) => line.kind === "context")).toBe(true);
    expect(result).toHaveLength(3);
  });

  test("anchors on unique lines around repeated boilerplate (Patience)", () => {
    const before = [
      "function a() {",
      "  return 1;",
      "}",
      "",
      "function b() {",
      "  return 2;",
      "}",
    ].join("\n");
    const after = [
      "function a() {",
      "  return 1;",
      "}",
      "",
      "function inserted() {",
      "  return 99;",
      "}",
      "",
      "function b() {",
      "  return 2;",
      "}",
    ].join("\n");

    const lines = diffLines(before, after);
    expect(reconstructBefore(lines)).toEqual(before.split("\n"));
    expect(reconstructAfter(lines)).toEqual(after.split("\n"));

    const added = lines.filter((line) => line.kind === "add");
    expect(added.map((line) => line.text)).toEqual([
      "function inserted() {",
      "  return 99;",
      "}",
      "",
    ]);
    expect(lines.some((line) => line.kind === "remove")).toBe(false);
  });

  test("handles reordered unique anchors via LIS", () => {
    const before = "A\nB\nC\nD";
    const after = "A\nC\nB\nD";
    const lines = diffLines(before, after);
    expect(reconstructBefore(lines)).toEqual(["A", "B", "C", "D"]);
    expect(reconstructAfter(lines)).toEqual(["A", "C", "B", "D"]);
    // A and D are prefix/suffix; one of B/C is kept as context, the other moves.
    const contextTexts = lines
      .filter((line) => line.kind === "context")
      .map((line) => line.text);
    expect(contextTexts).toHaveLength(3);
    expect(contextTexts[0]).toBe("A");
    expect(contextTexts[2]).toBe("D");
  });

  test("falls back to Myers when there are no unique matching lines", () => {
    const before = "x\ny\nx\ny";
    const after = "x\nx\ny\nx";
    const lines = diffLines(before, after);
    expect(reconstructBefore(lines)).toEqual(["x", "y", "x", "y"]);
    expect(reconstructAfter(lines)).toEqual(["x", "x", "y", "x"]);
    // Line numbers must be strictly increasing for non-null entries.
    let lastOld = 0;
    let lastNew = 0;
    for (const line of lines) {
      if (line.oldLine !== null) {
        expect(line.oldLine).toBe(lastOld + 1);
        lastOld = line.oldLine;
      }
      if (line.newLine !== null) {
        expect(line.newLine).toBe(lastNew + 1);
        lastNew = line.newLine;
      }
    }
  });
});

describe("groupHunks", () => {
  test("returns empty array when there are no changes", () => {
    const lines = diffLines("a\nb\nc", "a\nb\nc");
    expect(groupHunks(lines)).toEqual([]);
  });

  test("groups distant changes into separate hunks with default context of 3", () => {
    const before = Array.from(
      { length: 20 },
      (_, i) => `line ${String(i + 1)}`,
    );
    const after = [...before];
    after[1] = "line 2 edited";
    after[17] = "line 18 edited";

    const lines = diffLines(before.join("\n"), after.join("\n"));
    const hunks = groupHunks(lines);
    expect(hunks).toHaveLength(2);

    expect(hunks[0]).toMatchObject({
      oldStart: 1,
      oldCount: 5,
      newStart: 1,
      newCount: 5,
    });
    expect(hunks[1]).toMatchObject({
      oldStart: 15,
      oldCount: 6,
      newStart: 15,
      newCount: 6,
    });
  });

  test("merges adjacent/overlapping hunk windows", () => {
    const before = Array.from(
      { length: 10 },
      (_, i) => `line ${String(i + 1)}`,
    );
    const after = [...before];
    after[1] = "line 2 edited";
    after[6] = "line 7 edited";

    const lines = diffLines(before.join("\n"), after.join("\n"));
    const hunks = groupHunks(lines, 3);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]?.oldStart).toBe(1);
    expect(hunks[0]?.oldCount).toBe(10);
  });

  test("supports zero context lines", () => {
    const lines = diffLines("a\nb\nc", "a\nB\nc");
    const hunks = groupHunks(lines, 0);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toEqual({
      oldStart: 2,
      oldCount: 1,
      newStart: 2,
      newCount: 1,
      lines: [
        { kind: "remove", text: "b", oldLine: 2, newLine: null },
        { kind: "add", text: "B", oldLine: null, newLine: 2 },
      ],
    });
  });
});

describe("diffInlineWords", () => {
  test("highlights changed words while preserving equal segments", () => {
    const { removed, added } = diffInlineWords(
      "The quick brown fox jumps.",
      "The fast brown dog jumps.",
    );
    expect(removed).toEqual([
      { kind: "equal", text: "The " },
      { kind: "remove", text: "quick" },
      { kind: "equal", text: " brown " },
      { kind: "remove", text: "fox" },
      { kind: "equal", text: " jumps." },
    ]);
    expect(added).toEqual([
      { kind: "equal", text: "The " },
      { kind: "add", text: "fast" },
      { kind: "equal", text: " brown " },
      { kind: "add", text: "dog" },
      { kind: "equal", text: " jumps." },
    ]);
  });

  test("handles empty and identical lines", () => {
    expect(diffInlineWords("same", "same")).toEqual({
      removed: [{ kind: "equal", text: "same" }],
      added: [{ kind: "equal", text: "same" }],
    });
    expect(diffInlineWords("", "added text")).toEqual({
      removed: [],
      added: [{ kind: "add", text: "added text" }],
    });
    expect(diffInlineWords("removed text", "")).toEqual({
      removed: [{ kind: "remove", text: "removed text" }],
      added: [],
    });
  });
});

describe("changedLineRanges", () => {
  test("returns contiguous 1-based ranges of added lines in after", () => {
    const before = [
      "# Plan",
      "",
      "Step 1: init",
      "Step 2: build",
      "Step 3: test",
      "Step 4: ship",
    ].join("\n");
    const after = [
      "# Plan",
      "",
      "Step 1: initialize",
      "Step 1b: verify",
      "Step 2: build",
      "Step 3: test",
      "Step 4: ship it",
    ].join("\n");

    expect(changedLineRanges(before, after)).toEqual([
      { start: 3, end: 4 },
      { start: 7, end: 7 },
    ]);
  });

  test("returns empty array when there are no added lines", () => {
    expect(changedLineRanges("a\nb\nc", "a\nc")).toEqual([]);
    expect(changedLineRanges("a\nb", "a\nb")).toEqual([]);
  });
});
