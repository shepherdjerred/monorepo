import type { DiffHunk, DiffLine } from "./doc-diff.ts";

function findPrecedingLine(
  lines: readonly DiffLine[],
  beforeIndex: number,
  field: "oldLine" | "newLine",
): number {
  for (let i = beforeIndex - 1; i >= 0; i -= 1) {
    const value = lines[i]?.[field];
    if (value !== null && value !== undefined) return value;
  }
  return 0;
}

function buildHunk(
  lines: readonly DiffLine[],
  start: number,
  end: number,
): DiffHunk {
  const hunkLines = lines.slice(start, end + 1);
  let oldCount = 0;
  let newCount = 0;
  let firstOld: number | null = null;
  let firstNew: number | null = null;

  for (const line of hunkLines) {
    if (line.oldLine !== null) {
      firstOld ??= line.oldLine;
      oldCount += 1;
    }
    if (line.newLine !== null) {
      firstNew ??= line.newLine;
      newCount += 1;
    }
  }

  return {
    oldStart: firstOld ?? findPrecedingLine(lines, start, "oldLine"),
    oldCount,
    newStart: firstNew ?? findPrecedingLine(lines, start, "newLine"),
    newCount,
    lines: hunkLines,
  };
}

/** Group diff lines into hunks with `context` surrounding unchanged lines. */
export function groupHunks(
  lines: readonly DiffLine[],
  context = 3,
): DiffHunk[] {
  const safeContext = Math.max(0, Math.floor(context));
  const changeIndices: number[] = [];
  for (const [i, line] of lines.entries()) {
    if (line.kind !== "context") {
      changeIndices.push(i);
    }
  }
  if (changeIndices.length === 0) return [];

  const windows: { start: number; end: number }[] = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - safeContext);
    const end = Math.min(lines.length - 1, idx + safeContext);
    const last = windows.at(-1);
    if (last !== undefined && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
    } else {
      windows.push({ start, end });
    }
  }

  return windows.map(({ start, end }) => buildHunk(lines, start, end));
}
