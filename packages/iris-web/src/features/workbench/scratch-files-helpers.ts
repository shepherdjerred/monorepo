export type ScratchFileSummary = {
  readonly relativePath: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly updatedAt: string;
  readonly isBinary: boolean;
};

export type ScratchFileDocument = {
  readonly relativePath: string;
  readonly content: string;
  readonly sizeBytes: number;
  readonly updatedAt: string;
  readonly truncated: boolean;
  readonly isBinary: boolean;
};

export function formatScratchBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

export function isMarkdownScratchFile(relativePath: string): boolean {
  const lower = relativePath.toLowerCase();
  return lower.endsWith(".md") || lower.endsWith(".markdown");
}

export function splitFileExtension(
  relativePath: string,
): readonly [string, string] {
  const lastSlash = relativePath.lastIndexOf("/");
  const lastDot = relativePath.lastIndexOf(".");
  if (lastDot <= lastSlash + 1) return [relativePath, ""];
  return [relativePath.slice(0, lastDot), relativePath.slice(lastDot)];
}

function findPreferredScratchDoc(
  files: readonly ScratchFileSummary[],
): ScratchFileSummary | undefined {
  const textFiles = files.filter((file) => !file.isBinary);
  return (
    textFiles.find((file) => file.relativePath.toLowerCase() === "plan.md") ??
    textFiles.find((file) => file.relativePath.toLowerCase() === "todo.md") ??
    textFiles.find((file) => file.name.toLowerCase() === "plan.md") ??
    textFiles.find((file) => file.name.toLowerCase() === "todo.md")
  );
}

function parseIsoTime(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

export function pickDefaultScratchPath(
  files: readonly ScratchFileSummary[],
  initialPath?: string,
): string | null {
  if (files.length === 0) return null;
  if (
    initialPath !== undefined &&
    files.some((file) => file.relativePath === initialPath)
  ) {
    return initialPath;
  }
  const preferred = findPreferredScratchDoc(files);
  if (preferred !== undefined) return preferred.relativePath;

  const nonBinary = files.filter((file) => !file.isBinary);
  const pool = nonBinary.length > 0 ? nonBinary : files;
  let newest = pool[0];
  if (newest === undefined) return null;
  let newestMs = parseIsoTime(newest.updatedAt);
  for (const entry of pool) {
    const entryMs = parseIsoTime(entry.updatedAt);
    if (entryMs > newestMs) {
      newest = entry;
      newestMs = entryMs;
    }
  }
  return newest.relativePath;
}
