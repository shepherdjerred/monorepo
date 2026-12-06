import type { QueryOutcome } from "@shepherdjerred/loaded";
import {
  diffInlineWords,
  type DiffHunk,
  type DiffLine,
  type InlineSegment,
} from "#client/lib/doc-diff.ts";

export async function fetchMarkdownDocument(
  documentUrl: string,
  signal: AbortSignal,
): Promise<QueryOutcome<string>> {
  const res = await fetch(documentUrl, {
    referrerPolicy: "no-referrer",
    signal,
  });
  if (!res.ok) {
    const error = new Error(
      `Could not load the document (${String(res.status)})`,
    );
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      return { kind: "unavailable", error };
    }
    throw error;
  }
  return { kind: "data", value: await res.text() };
}

export type DiffSection =
  | {
      readonly kind: "gap";
      readonly id: number;
      readonly lines: readonly DiffLine[];
    }
  | { readonly kind: "hunk"; readonly id: number; readonly hunk: DiffHunk };

export function buildSections(
  allLines: readonly DiffLine[],
  hunks: readonly DiffHunk[],
): DiffSection[] {
  const sections: DiffSection[] = [];
  let cursor = 0;
  let nextId = 0;

  for (const hunk of hunks) {
    const first = hunk.lines[0];
    const start =
      first === undefined ? cursor : allLines.indexOf(first, cursor);
    if (start > cursor) {
      sections.push({
        kind: "gap",
        id: nextId,
        lines: allLines.slice(cursor, start),
      });
      nextId += 1;
    }
    sections.push({ kind: "hunk", id: nextId, hunk });
    nextId += 1;
    cursor = Math.max(cursor, start) + hunk.lines.length;
  }

  if (cursor < allLines.length) {
    sections.push({ kind: "gap", id: nextId, lines: allLines.slice(cursor) });
  }

  return sections;
}

type ChangeBlock =
  | { readonly kind: "context"; readonly line: DiffLine }
  | {
      readonly kind: "change";
      readonly removes: readonly DiffLine[];
      readonly adds: readonly DiffLine[];
    };

function takeRun(
  lines: readonly DiffLine[],
  start: number,
  kind: DiffLine["kind"],
): { items: DiffLine[]; next: number } {
  const items: DiffLine[] = [];
  let i = start;
  while (i < lines.length && lines[i]?.kind === kind) {
    const line = lines[i];
    if (line !== undefined) items.push(line);
    i += 1;
  }
  return { items, next: i };
}

function collectChangeBlocks(lines: readonly DiffLine[]): ChangeBlock[] {
  const blocks: ChangeBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const current = lines[i];
    if (current === undefined) break;
    if (current.kind === "context") {
      blocks.push({ kind: "context", line: current });
      i += 1;
      continue;
    }
    const rem = takeRun(lines, i, "remove");
    const add = takeRun(lines, rem.next, "add");
    blocks.push({ kind: "change", removes: rem.items, adds: add.items });
    i = add.next;
  }

  return blocks;
}

export type UnifiedRow = {
  readonly line: DiffLine;
  readonly segments: readonly InlineSegment[] | null;
};

export type SplitRow = {
  readonly left: DiffLine | null;
  readonly leftSegments: readonly InlineSegment[] | null;
  readonly right: DiffLine | null;
  readonly rightSegments: readonly InlineSegment[] | null;
};

function pairSegments(
  removes: readonly DiffLine[],
  adds: readonly DiffLine[],
): readonly ({
  readonly removed: readonly InlineSegment[];
  readonly added: readonly InlineSegment[];
} | null)[] {
  const pairCount = Math.min(removes.length, adds.length);
  return Array.from({ length: pairCount }, (_, idx) => {
    const rem = removes[idx];
    const add = adds[idx];
    return rem === undefined || add === undefined
      ? null
      : diffInlineWords(rem.text, add.text);
  });
}

export function buildUnifiedRows(lines: readonly DiffLine[]): UnifiedRow[] {
  const rows: UnifiedRow[] = [];
  for (const block of collectChangeBlocks(lines)) {
    if (block.kind === "context") {
      rows.push({ line: block.line, segments: null });
      continue;
    }
    const pairs = pairSegments(block.removes, block.adds);
    for (const [idx, line] of block.removes.entries()) {
      rows.push({ line, segments: pairs[idx]?.removed ?? null });
    }
    for (const [idx, line] of block.adds.entries()) {
      rows.push({ line, segments: pairs[idx]?.added ?? null });
    }
  }
  return rows;
}

export function buildSplitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  for (const block of collectChangeBlocks(lines)) {
    if (block.kind === "context") {
      rows.push({
        left: block.line,
        leftSegments: null,
        right: block.line,
        rightSegments: null,
      });
      continue;
    }
    const pairs = pairSegments(block.removes, block.adds);
    const rowCount = Math.max(block.removes.length, block.adds.length);
    for (let k = 0; k < rowCount; k += 1) {
      rows.push({
        left: block.removes[k] ?? null,
        leftSegments: pairs[k]?.removed ?? null,
        right: block.adds[k] ?? null,
        rightSegments: pairs[k]?.added ?? null,
      });
    }
  }
  return rows;
}
