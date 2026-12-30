import type { BrokerRequest } from "@shepherdjerred/iris-protocol/approvals";

const MAX_DIFF_READ_BYTES = 16 * 1024;
const MAX_DIFF_LINES = 80;
const DIFF_CTX = 3;
const APPEND_CTX_TAIL = 5;
const MAX_LCS_CELLS = 40_000;

type ObsidianWriteMode = Extract<
  BrokerRequest,
  { action: "obsidian_write" }
>["mode"];

export type ObsidianDiffLine = {
  readonly type: "ctx" | "add" | "del";
  readonly text: string;
};

export type ObsidianDiffResult = {
  readonly diffLines: readonly ObsidianDiffLine[];
  readonly diffTruncated: boolean;
};

function splitLinesForDiff(text: string): string[] {
  if (text === "") return [];
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function findCommonEdges(
  oldLines: readonly string[],
  newLines: readonly string[],
): { readonly prefixLen: number; readonly suffixLen: number } {
  const maxPrefix = Math.min(oldLines.length, newLines.length);
  let prefixLen = 0;
  while (prefixLen < maxPrefix && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen += 1;
  }
  const maxSuffix = Math.min(oldLines.length, newLines.length) - prefixLen;
  let suffixLen = 0;
  while (
    suffixLen < maxSuffix &&
    oldLines[oldLines.length - 1 - suffixLen] ===
      newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }
  return { prefixLen, suffixLen };
}

function buildLcsTable(
  oldMid: readonly string[],
  newMid: readonly string[],
): Uint32Array {
  const cols = newMid.length + 1;
  const dp = new Uint32Array((oldMid.length + 1) * cols);
  for (let i = oldMid.length - 1; i >= 0; i -= 1) {
    for (let j = newMid.length - 1; j >= 0; j -= 1) {
      dp[i * cols + j] =
        oldMid[i] === newMid[j]
          ? 1 + (dp[(i + 1) * cols + j + 1] ?? 0)
          : Math.max(dp[(i + 1) * cols + j] ?? 0, dp[i * cols + j + 1] ?? 0);
    }
  }
  return dp;
}

function computeMiddleDiff(
  oldMid: readonly string[],
  newMid: readonly string[],
): ObsidianDiffLine[] {
  const m = oldMid.length;
  const n = newMid.length;
  if (m * n > MAX_LCS_CELLS) {
    return [
      ...oldMid.map((text): ObsidianDiffLine => ({ type: "del", text })),
      ...newMid.map((text): ObsidianDiffLine => ({ type: "add", text })),
    ];
  }
  const cols = n + 1;
  const dp = buildLcsTable(oldMid, newMid);
  const out: ObsidianDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && oldMid[i] === newMid[j]) {
      out.push({ type: "ctx", text: oldMid[i] ?? "" });
      i += 1;
      j += 1;
    } else if (
      i < m &&
      (j >= n || (dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + j + 1] ?? 0))
    ) {
      out.push({ type: "del", text: oldMid[i] ?? "" });
      i += 1;
    } else {
      out.push({ type: "add", text: newMid[j] ?? "" });
      j += 1;
    }
  }
  return out;
}

function filterContextLines(
  ops: readonly ObsidianDiffLine[],
): ObsidianDiffLine[] {
  const keep = new Uint8Array(ops.length);
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx]?.type === "ctx") continue;
    const lo = Math.max(0, idx - DIFF_CTX);
    const hi = Math.min(ops.length - 1, idx + DIFF_CTX);
    keep.fill(1, lo, hi + 1);
  }
  return ops.filter((_, idx) => keep[idx] === 1);
}

function buildCompactObsidianDiff(options: {
  readonly mode: ObsidianWriteMode;
  readonly existingText: string;
  readonly newContent: string;
  readonly bytesTruncated: boolean;
}): ObsidianDiffResult {
  const oldLines = splitLinesForDiff(options.existingText);
  const newLines = splitLinesForDiff(options.newContent);
  if (options.mode === "append") {
    const combined: ObsidianDiffLine[] = [
      ...oldLines
        .slice(-APPEND_CTX_TAIL)
        .map((text): ObsidianDiffLine => ({ type: "ctx", text })),
      ...newLines.map((text): ObsidianDiffLine => ({ type: "add", text })),
    ];
    return {
      diffLines: combined.slice(0, MAX_DIFF_LINES),
      diffTruncated: options.bytesTruncated || combined.length > MAX_DIFF_LINES,
    };
  }
  const { prefixLen, suffixLen } = findCommonEdges(oldLines, newLines);
  if (prefixLen === oldLines.length && prefixLen === newLines.length) {
    return { diffLines: [], diffTruncated: options.bytesTruncated };
  }
  const oldMid = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const newMid = newLines.slice(prefixLen, newLines.length - suffixLen);
  const prefixCtx = oldLines
    .slice(Math.max(0, prefixLen - DIFF_CTX), prefixLen)
    .map((text): ObsidianDiffLine => ({ type: "ctx", text }));
  const suffixCtx = oldLines
    .slice(oldLines.length - suffixLen, oldLines.length - suffixLen + DIFF_CTX)
    .map((text): ObsidianDiffLine => ({ type: "ctx", text }));
  const compact = filterContextLines([
    ...prefixCtx,
    ...computeMiddleDiff(oldMid, newMid),
    ...suffixCtx,
  ]);
  return {
    diffLines: compact.slice(0, MAX_DIFF_LINES),
    diffTruncated: options.bytesTruncated || compact.length > MAX_DIFF_LINES,
  };
}

export async function computeExistingObsidianDiff(options: {
  readonly targetPath: string;
  readonly previousBytes: number;
  readonly mode: ObsidianWriteMode;
  readonly newContent: string;
  readonly newBytes: number;
}): Promise<ObsidianDiffResult> {
  const { targetPath, previousBytes, mode, newContent, newBytes } = options;
  const start =
    mode === "append" ? Math.max(0, previousBytes - MAX_DIFF_READ_BYTES) : 0;
  const end =
    mode === "append"
      ? previousBytes
      : Math.min(previousBytes, MAX_DIFF_READ_BYTES);
  const existingText = await Bun.file(targetPath)
    .slice(start, end)
    .text()
    .catch(() => "");
  const newSlice =
    mode === "overwrite" && newBytes > MAX_DIFF_READ_BYTES
      ? newContent.slice(0, MAX_DIFF_READ_BYTES)
      : newContent;
  const bytesTruncated =
    previousBytes > MAX_DIFF_READ_BYTES ||
    (mode === "overwrite" && newBytes > MAX_DIFF_READ_BYTES);
  return buildCompactObsidianDiff({
    mode,
    existingText,
    newContent: newSlice,
    bytesTruncated,
  });
}
