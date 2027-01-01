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

export type ScratchDirectMediaKind =
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "binary";

export type ScratchTextKind =
  | "html"
  | "markdown"
  | "mermaid"
  | "geojson"
  | "csv"
  | "json"
  | "text";

export type ScratchPreviewKind = ScratchDirectMediaKind | ScratchTextKind;

const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".bmp",
  ".ico",
  ".svg",
  ".heic",
  ".heif",
]);
const VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".mov"]);
const AUDIO_EXTS = new Set([
  ".mp3",
  ".wav",
  ".ogg",
  ".m4a",
  ".flac",
  ".aac",
  ".opus",
]);
const HTML_EXTS = new Set([".html", ".htm"]);
const MARKDOWN_EXTS = new Set([".md", ".markdown"]);
const MERMAID_EXTS = new Set([".mmd", ".mermaid"]);
const GEOJSON_EXTS = new Set([".geojson"]);
const CSV_EXTS = new Set([".csv", ".tsv"]);

export function formatScratchBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

export function splitFileExtension(
  relativePath: string,
): readonly [string, string] {
  const lastSlash = relativePath.lastIndexOf("/");
  const lastDot = relativePath.lastIndexOf(".");
  if (lastDot <= lastSlash + 1) return [relativePath, ""];
  return [relativePath.slice(0, lastDot), relativePath.slice(lastDot)];
}

export function isMarkdownScratchFile(relativePath: string): boolean {
  const [, ext] = splitFileExtension(relativePath);
  return MARKDOWN_EXTS.has(ext.toLowerCase());
}

export function classifyScratchPreviewKind(
  relativePath: string,
  isBinary: boolean,
): ScratchPreviewKind {
  const ext = splitFileExtension(relativePath)[1].toLowerCase();
  if (IMAGE_EXTS.has(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (isBinary) return "binary";
  if (HTML_EXTS.has(ext)) return "html";
  if (MARKDOWN_EXTS.has(ext)) return "markdown";
  if (MERMAID_EXTS.has(ext)) return "mermaid";
  if (GEOJSON_EXTS.has(ext)) return "geojson";
  if (CSV_EXTS.has(ext)) return "csv";
  if (ext === ".json") return "json";
  return "text";
}

export function isDirectMediaPreviewKind(kind: ScratchPreviewKind): boolean {
  return (
    kind === "image" ||
    kind === "pdf" ||
    kind === "video" ||
    kind === "audio" ||
    kind === "binary"
  );
}

export function scratchRawUrl(sessionId: string, relativePath: string): string {
  return `/api/scratch/${encodeURIComponent(sessionId)}/raw?path=${encodeURIComponent(relativePath)}`;
}

export function scratchDownloadUrl(
  sessionId: string,
  relativePath: string,
): string {
  return `/api/scratch/${encodeURIComponent(sessionId)}/raw?path=${encodeURIComponent(relativePath)}&download=1`;
}

export function scratchHtmlPreviewUrl(
  sessionId: string,
  relativePath: string,
): string {
  return `/api/scratch/${encodeURIComponent(sessionId)}/html-preview?path=${encodeURIComponent(relativePath)}`;
}

export type ParsedDelimitedColumn = {
  readonly id: string;
  readonly label: string;
};

export type ParsedDelimitedRow = {
  readonly id: string;
  readonly cells: readonly string[];
};

export type ParsedDelimitedTable = {
  readonly headers: readonly ParsedDelimitedColumn[];
  readonly rows: readonly ParsedDelimitedRow[];
  readonly truncatedRows: boolean;
};

type CsvCursor = {
  readonly delimiter: "," | "\t";
  readonly maxRows: number;
  index: number;
  inQuotes: boolean;
  field: string;
  row: string[];
  readonly rows: string[][];
  truncatedRows: boolean;
};

function commitCsvRow(cursor: CsvCursor): void {
  cursor.row.push(cursor.field);
  cursor.field = "";
  if (cursor.row.length === 1 && cursor.row[0] === "") {
    cursor.row = [];
    return;
  }
  if (cursor.rows.length > cursor.maxRows) {
    cursor.truncatedRows = true;
    cursor.row = [];
    return;
  }
  cursor.rows.push(cursor.row);
  cursor.row = [];
}

function advanceQuotedChar(cursor: CsvCursor, raw: string, ch: string): void {
  if (ch !== '"') {
    cursor.field += ch;
    return;
  }
  if (raw[cursor.index + 1] === '"') {
    cursor.field += '"';
    cursor.index += 1;
  } else {
    cursor.inQuotes = false;
  }
}

function advancePlainChar(cursor: CsvCursor, raw: string, ch: string): void {
  if (ch === cursor.delimiter) {
    cursor.row.push(cursor.field);
    cursor.field = "";
    return;
  }
  switch (ch) {
    case '"':
      cursor.inQuotes = true;
      break;
    case "\r":
      if (raw[cursor.index + 1] === "\n") cursor.index += 1;
      commitCsvRow(cursor);
      break;
    case "\n":
      commitCsvRow(cursor);
      break;
    default:
      cursor.field += ch;
      break;
  }
}

export function parseDelimitedTable(
  raw: string,
  delimiter: "," | "\t",
  maxRows = 300,
): ParsedDelimitedTable | null {
  const cursor: CsvCursor = {
    delimiter,
    maxRows,
    index: 0,
    inQuotes: false,
    field: "",
    row: [],
    rows: [],
    truncatedRows: false,
  };

  while (cursor.index < raw.length && !cursor.truncatedRows) {
    const ch = raw[cursor.index] ?? "";
    if (cursor.inQuotes) advanceQuotedChar(cursor, raw, ch);
    else advancePlainChar(cursor, raw, ch);
    cursor.index += 1;
  }
  if (!cursor.truncatedRows && (cursor.field !== "" || cursor.row.length > 0)) {
    commitCsvRow(cursor);
  }
  const [headerRow, ...body] = cursor.rows;
  if (headerRow === undefined || headerRow.length === 0) return null;
  return {
    headers: headerRow.map((label, idx) => ({
      id: `col-${String(idx)}`,
      label,
    })),
    rows: body.map((cells, idx) => ({ id: `row-${String(idx)}`, cells })),
    truncatedRows: cursor.truncatedRows,
  };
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
  const previewableMedia = files.filter(
    (file) =>
      file.isBinary &&
      classifyScratchPreviewKind(file.relativePath, file.isBinary) !== "binary",
  );
  const pool =
    nonBinary.length > 0
      ? nonBinary
      : previewableMedia.length > 0
        ? previewableMedia
        : files;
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
