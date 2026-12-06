/**
 * Pure TypeScript Patience diff engine with Myers fallback, hunk grouping,
 * word-level inline diffing, and changed line range extraction.
 */

export type DiffLine = {
  readonly kind: "context" | "add" | "remove";
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
};

export type DiffHunk = {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
  readonly lines: readonly DiffLine[];
};

export type InlineSegment = {
  readonly kind: "equal" | "add" | "remove";
  readonly text: string;
};

export type LineRange = {
  /** 1-based inclusive start line in `after`. */
  readonly start: number;
  /** 1-based inclusive end line in `after`. */
  readonly end: number;
};

const MAX_MYERS_D = 2000;
const WORD_TOKEN_RE = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]+/gu;

type SlicePair = {
  readonly a: readonly string[];
  readonly aStart: number;
  readonly aEnd: number;
  readonly b: readonly string[];
  readonly bStart: number;
  readonly bEnd: number;
};

type MatchPair = {
  readonly aIndex: number;
  readonly bIndex: number;
};

type EditOp =
  | {
      readonly kind: "context";
      readonly aIndex: number;
      readonly bIndex: number;
    }
  | { readonly kind: "remove"; readonly aIndex: number }
  | { readonly kind: "add"; readonly bIndex: number };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const trimmed = normalized.endsWith("\n")
    ? normalized.slice(0, -1)
    : normalized;
  return trimmed.split("\n");
}

function findInsertionSlot(
  pairs: readonly MatchPair[],
  tails: readonly number[],
  targetB: number,
): number {
  let lo = 0;
  let hi = tails.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const tailIdx = tails[mid];
    const tailPair = tailIdx === undefined ? undefined : pairs[tailIdx];
    if (tailPair !== undefined && tailPair.bIndex < targetB) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Longest increasing subsequence on `bIndex` over pairs sorted by `aIndex`.
 * Runs in O(k log k) using patience sorting backpointers.
 */
function longestIncreasingPairs(pairs: readonly MatchPair[]): MatchPair[] {
  if (pairs.length === 0) return [];

  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);

  for (const [i, pair] of pairs.entries()) {
    const slot = findInsertionSlot(pairs, tails, pair.bIndex);
    if (slot > 0) {
      prev[i] = tails[slot - 1] ?? -1;
    }
    tails[slot] = i;
  }

  const result: MatchPair[] = [];
  let idx = tails.at(-1) ?? -1;
  while (idx >= 0) {
    const pair = pairs[idx];
    if (pair !== undefined) result.push(pair);
    idx = prev[idx] ?? -1;
  }
  result.reverse();
  return result;
}

function countUniqueLines(
  lines: readonly string[],
  start: number,
  end: number,
): { counts: Map<string, number>; positions: Map<string, number> } {
  const counts = new Map<string, number>();
  const positions = new Map<string, number>();
  for (let i = start; i < end; i += 1) {
    const line = lines[i] ?? "";
    counts.set(line, (counts.get(line) ?? 0) + 1);
    positions.set(line, i);
  }
  return { counts, positions };
}

/** Unique lines appearing once in both slices, anchored by their LIS. */
function uniqueMatchingAnchors(slice: SlicePair): MatchPair[] {
  const left = countUniqueLines(slice.a, slice.aStart, slice.aEnd);
  const right = countUniqueLines(slice.b, slice.bStart, slice.bEnd);

  const pairs: MatchPair[] = [];
  for (let i = slice.aStart; i < slice.aEnd; i += 1) {
    const line = slice.a[i] ?? "";
    if (left.counts.get(line) === 1 && right.counts.get(line) === 1) {
      const bIndex = right.positions.get(line);
      if (bIndex !== undefined) {
        pairs.push({ aIndex: i, bIndex });
      }
    }
  }

  return longestIncreasingPairs(pairs);
}

function emitAllRemoveAdd(slice: SlicePair, out: EditOp[]): void {
  for (let i = slice.aStart; i < slice.aEnd; i += 1) {
    out.push({ kind: "remove", aIndex: i });
  }
  for (let j = slice.bStart; j < slice.bEnd; j += 1) {
    out.push({ kind: "add", bIndex: j });
  }
}

function myersForward(
  slice: SlicePair,
  maxD: number,
): { foundD: number; trace: Int32Array[] } {
  const n = slice.aEnd - slice.aStart;
  const m = slice.bEnd - slice.bStart;
  const v = new Int32Array(2 * maxD + 1);
  const trace: Int32Array[] = [];

  for (let d = 0; d <= maxD; d += 1) {
    trace.push(v.slice(maxD - d, maxD + d + 1));
    for (let k = -d; k <= d; k += 2) {
      const kIdx = maxD + k;
      const moveDown =
        k === -d || (k !== d && (v[kIdx - 1] ?? 0) < (v[kIdx + 1] ?? 0));
      let x = moveDown ? (v[kIdx + 1] ?? 0) : (v[kIdx - 1] ?? 0) + 1;
      let y = x - k;
      while (
        x < n &&
        y < m &&
        slice.a[slice.aStart + x] === slice.b[slice.bStart + y]
      ) {
        x += 1;
        y += 1;
      }
      v[kIdx] = x;
      if (x >= n && y >= m) {
        return { foundD: d, trace };
      }
    }
  }

  return { foundD: -1, trace };
}

function prevDiagonal(snap: Int32Array, d: number, k: number): number {
  const goDown =
    k === -d || (k !== d && (snap[k - 1 + d] ?? 0) < (snap[k + 1 + d] ?? 0));
  return goDown ? k + 1 : k - 1;
}

function myersBacktrack(
  slice: SlicePair,
  foundD: number,
  trace: readonly Int32Array[],
  out: EditOp[],
): void {
  const reversed: EditOp[] = [];
  let x = slice.aEnd - slice.aStart;
  let y = slice.bEnd - slice.bStart;

  for (let d = foundD; d > 0; d -= 1) {
    const snap = trace[d];
    if (snap === undefined) break;
    const prevK = prevDiagonal(snap, d, x - y);
    const prevX = snap[prevK + d] ?? 0;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      reversed.push({
        kind: "context",
        aIndex: slice.aStart + x,
        bIndex: slice.bStart + y,
      });
    }

    if (x === prevX) {
      y -= 1;
      reversed.push({ kind: "add", bIndex: slice.bStart + y });
    } else {
      x -= 1;
      reversed.push({ kind: "remove", aIndex: slice.aStart + x });
    }
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversed.push({
      kind: "context",
      aIndex: slice.aStart + x,
      bIndex: slice.bStart + y,
    });
  }

  for (let i = reversed.length - 1; i >= 0; i -= 1) {
    const op = reversed[i];
    if (op !== undefined) out.push(op);
  }
}

/**
 * Myers O((N+M)D) diff on `slice`.
 * Falls back to remove-all + add-all if the edit distance exceeds `MAX_MYERS_D`.
 */
function myersDiff(slice: SlicePair, out: EditOp[]): void {
  const n = slice.aEnd - slice.aStart;
  const m = slice.bEnd - slice.bStart;
  if (n === 0 || m === 0) {
    emitAllRemoveAdd(slice, out);
    return;
  }

  const maxD = Math.min(n + m, MAX_MYERS_D);
  const { foundD, trace } = myersForward(slice, maxD);
  if (foundD < 0) {
    emitAllRemoveAdd(slice, out);
    return;
  }
  myersBacktrack(slice, foundD, trace, out);
}

function diffInner(slice: SlicePair, out: EditOp[]): void {
  if (slice.aStart === slice.aEnd || slice.bStart === slice.bEnd) {
    emitAllRemoveAdd(slice, out);
    return;
  }

  const anchors = uniqueMatchingAnchors(slice);
  if (anchors.length === 0) {
    myersDiff(slice, out);
    return;
  }

  let curA = slice.aStart;
  let curB = slice.bStart;
  for (const anchor of anchors) {
    patienceDiffSlice(
      {
        a: slice.a,
        aStart: curA,
        aEnd: anchor.aIndex,
        b: slice.b,
        bStart: curB,
        bEnd: anchor.bIndex,
      },
      out,
    );
    out.push({ kind: "context", aIndex: anchor.aIndex, bIndex: anchor.bIndex });
    curA = anchor.aIndex + 1;
    curB = anchor.bIndex + 1;
  }

  patienceDiffSlice(
    {
      a: slice.a,
      aStart: curA,
      aEnd: slice.aEnd,
      b: slice.b,
      bStart: curB,
      bEnd: slice.bEnd,
    },
    out,
  );
}

function patienceDiffSlice(slice: SlicePair, out: EditOp[]): void {
  let prefixA = slice.aStart;
  let prefixB = slice.bStart;
  while (
    prefixA < slice.aEnd &&
    prefixB < slice.bEnd &&
    slice.a[prefixA] === slice.b[prefixB]
  ) {
    out.push({ kind: "context", aIndex: prefixA, bIndex: prefixB });
    prefixA += 1;
    prefixB += 1;
  }

  let suffixA = slice.aEnd;
  let suffixB = slice.bEnd;
  const suffixOps: EditOp[] = [];
  while (
    suffixA > prefixA &&
    suffixB > prefixB &&
    slice.a[suffixA - 1] === slice.b[suffixB - 1]
  ) {
    suffixA -= 1;
    suffixB -= 1;
    suffixOps.push({ kind: "context", aIndex: suffixA, bIndex: suffixB });
  }

  if (prefixA < suffixA || prefixB < suffixB) {
    diffInner(
      {
        a: slice.a,
        aStart: prefixA,
        aEnd: suffixA,
        b: slice.b,
        bStart: prefixB,
        bEnd: suffixB,
      },
      out,
    );
  }

  for (let i = suffixOps.length - 1; i >= 0; i -= 1) {
    const op = suffixOps[i];
    if (op !== undefined) out.push(op);
  }
}

/** Compute line-level Patience diff between `before` and `after`. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  if (a.length === 0 && b.length === 0) return [];

  const ops: EditOp[] = [];
  patienceDiffSlice(
    { a, aStart: 0, aEnd: a.length, b, bStart: 0, bEnd: b.length },
    ops,
  );

  return ops.map((op): DiffLine => {
    if (op.kind === "context") {
      return {
        kind: "context",
        text: b[op.bIndex] ?? "",
        oldLine: op.aIndex + 1,
        newLine: op.bIndex + 1,
      };
    }
    if (op.kind === "remove") {
      return {
        kind: "remove",
        text: a[op.aIndex] ?? "",
        oldLine: op.aIndex + 1,
        newLine: null,
      };
    }
    return {
      kind: "add",
      text: b[op.bIndex] ?? "",
      oldLine: null,
      newLine: op.bIndex + 1,
    };
  });
}

function pushSegment(
  segments: InlineSegment[],
  kind: InlineSegment["kind"],
  text: string,
): void {
  if (text === "") return;
  const last = segments.at(-1);
  if (last?.kind === kind) {
    segments[segments.length - 1] = { kind, text: last.text + text };
  } else {
    segments.push({ kind, text });
  }
}

/** Word/token-level inline diff for a paired remove+add line. */
export function diffInlineWords(
  removed: string,
  added: string,
): {
  readonly removed: readonly InlineSegment[];
  readonly added: readonly InlineSegment[];
} {
  const aTokens = removed.match(WORD_TOKEN_RE) ?? [];
  const bTokens = added.match(WORD_TOKEN_RE) ?? [];

  const ops: EditOp[] = [];
  myersDiff(
    {
      a: aTokens,
      aStart: 0,
      aEnd: aTokens.length,
      b: bTokens,
      bStart: 0,
      bEnd: bTokens.length,
    },
    ops,
  );

  const removedSegments: InlineSegment[] = [];
  const addedSegments: InlineSegment[] = [];

  for (const op of ops) {
    switch (op.kind) {
      case "context": {
        const token = aTokens[op.aIndex] ?? "";
        pushSegment(removedSegments, "equal", token);
        pushSegment(addedSegments, "equal", token);
        break;
      }
      case "remove": {
        pushSegment(removedSegments, "remove", aTokens[op.aIndex] ?? "");
        break;
      }
      case "add": {
        pushSegment(addedSegments, "add", bTokens[op.bIndex] ?? "");
        break;
      }
    }
  }

  return { removed: removedSegments, added: addedSegments };
}

/**
 * Contiguous 1-based inclusive line ranges in `after` containing `"add"` lines.
 */
export function changedLineRanges(before: string, after: string): LineRange[] {
  const lines = diffLines(before, after);
  const ranges: { start: number; end: number }[] = [];

  for (const line of lines) {
    if (line.kind !== "add" || line.newLine === null) continue;
    const last = ranges.at(-1);
    if (last !== undefined && line.newLine === last.end + 1) {
      last.end = line.newLine;
    } else {
      ranges.push({ start: line.newLine, end: line.newLine });
    }
  }

  return ranges;
}
