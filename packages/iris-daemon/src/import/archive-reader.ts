import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { parseChatGptJson } from "#src/import/chatgpt-parser.ts";
import { parseClaudeJson } from "#src/import/claude-parser.ts";
import {
  parseGeminiActivityHtml,
  parseGeminiActivityJson,
} from "#src/import/gemini-parser.ts";
import {
  parseJsonArray,
  type ImportedConversation,
  type ImportFormat,
  type ParsedArchiveResult,
} from "#src/import/import-types.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

const MAX_DIR_DEPTH = 6;
const SKIPPED_DIR_NAMES = new Set([".git", "node_modules", "__MACOSX"]);

const ChatGptProbeSchema = z.union([
  z.object({ mapping: z.record(z.string(), z.unknown()) }),
  z.object({ conversation_id: z.string() }),
]);

const ClaudeProbeSchema = z.object({
  chat_messages: z.array(z.unknown()),
});

const GeminiProbeSchema = z.object({
  header: z.string(),
  title: z.string(),
});

export class ImportArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportArchiveError";
  }
}

export type ReadArchiveResult = {
  readonly format: ImportFormat;
  readonly conversations: readonly ImportedConversation[];
  readonly errors: readonly string[];
};

type SelectedEntry = {
  readonly entryPath: string;
  readonly kind: "json" | "html";
};

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

function classifyRelevantEntry(
  rawEntryPath: string,
): "conversations" | "myactivity-json" | "myactivity-html" | null {
  const normalized = rawEntryPath.replaceAll("\\", "/");
  if (
    normalized === "" ||
    normalized.endsWith("/") ||
    normalized.startsWith("__MACOSX/") ||
    normalized.includes("/__MACOSX/")
  ) {
    return null;
  }
  const base = path.posix.basename(normalized).toLowerCase();
  if (base.startsWith("._")) return null;
  if (
    base === "conversations.json" ||
    /^conversations-\d+\.json$/u.test(base)
  ) {
    return "conversations";
  }
  if (base === "myactivity.json") return "myactivity-json";
  if (base === "myactivity.html") return "myactivity-html";
  return null;
}

function preferGeminiPaths(paths: readonly string[]): readonly string[] {
  const geminiOnly = paths.filter((entry) => /gemini|bard/iu.test(entry));
  return geminiOnly.length > 0 ? geminiOnly : paths;
}

export function selectRelevantEntries(
  allPaths: readonly string[],
): readonly SelectedEntry[] {
  const conversations: string[] = [];
  const activityJson: string[] = [];
  const activityHtml: string[] = [];

  for (const entryPath of allPaths) {
    switch (classifyRelevantEntry(entryPath)) {
      case "conversations":
        conversations.push(entryPath);
        break;
      case "myactivity-json":
        activityJson.push(entryPath);
        break;
      case "myactivity-html":
        activityHtml.push(entryPath);
        break;
      case null:
        break;
    }
  }

  if (conversations.length > 0) {
    return [...conversations]
      .sort(naturalCompare)
      .map((entryPath) => ({ entryPath, kind: "json" }));
  }
  if (activityJson.length > 0) {
    return [...preferGeminiPaths(activityJson)]
      .sort(naturalCompare)
      .map((entryPath) => ({ entryPath, kind: "json" }));
  }
  if (activityHtml.length > 0) {
    return [...preferGeminiPaths(activityHtml)]
      .sort(naturalCompare)
      .map((entryPath) => ({ entryPath, kind: "html" }));
  }
  return [];
}

function inferFormatFromFilename(hintName: string | undefined): ImportFormat {
  if (hintName === undefined) return "auto";
  const base = path.posix
    .basename(hintName.replaceAll("\\", "/"))
    .toLowerCase();
  if (base.includes("myactivity")) return "gemini";
  if (/^conversations-\d+\.json$/u.test(base)) return "chatgpt";
  return "auto";
}

export function detectJsonFormat(
  rawJson: string,
  hintName?: string,
): ImportFormat {
  const parsed = parseJsonArray(rawJson, hintName ?? "input.json");
  if (!parsed.ok) return inferFormatFromFilename(hintName);
  for (const item of parsed.items.slice(0, 10)) {
    if (ChatGptProbeSchema.safeParse(item).success) return "chatgpt";
    if (ClaudeProbeSchema.safeParse(item).success) return "claude";
    if (GeminiProbeSchema.safeParse(item).success) return "gemini";
  }
  return inferFormatFromFilename(hintName);
}

function parseEntryContent(input: {
  readonly content: string;
  readonly kind: "json" | "html";
  readonly requestedFormat: ImportFormat;
  readonly label: string;
}): { readonly format: ImportFormat; readonly parsed: ParsedArchiveResult } {
  if (input.kind === "html") {
    return {
      format: "gemini",
      parsed: parseGeminiActivityHtml(input.content),
    };
  }
  const resolved =
    input.requestedFormat === "auto"
      ? detectJsonFormat(input.content, input.label)
      : input.requestedFormat;

  if (resolved === "chatgpt") {
    return {
      format: "chatgpt",
      parsed: parseChatGptJson(input.content, input.label),
    };
  }
  if (resolved === "claude") {
    return {
      format: "claude",
      parsed: parseClaudeJson(input.content, input.label),
    };
  }
  if (resolved === "gemini") {
    return {
      format: "gemini",
      parsed: parseGeminiActivityJson(input.content, input.label),
    };
  }
  const checked = parseJsonArray(input.content, input.label);
  if (!checked.ok) {
    throw new ImportArchiveError(checked.error);
  }
  if (checked.items.length === 0) {
    return { format: "auto", parsed: { conversations: [], errors: [] } };
  }
  throw new ImportArchiveError(
    `Could not auto-detect export format for ${input.label}; specify --format chatgpt|claude|gemini`,
  );
}

async function isZipFile(
  filePath: string,
  originalName: string | undefined,
): Promise<boolean> {
  const ext = path.extname(originalName ?? filePath).toLowerCase();
  if (ext === ".zip") return true;
  const slice = await Bun.file(filePath).slice(0, 4).arrayBuffer();
  const bytes = new Uint8Array(slice);
  if (bytes.byteLength < 4) return false;
  const isLocal =
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04;
  const isEmpty =
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x05 &&
    bytes[3] === 0x06;
  return isLocal || isEmpty;
}

async function parseSelectedEntries(
  selected: readonly SelectedEntry[],
  requestedFormat: ImportFormat,
  loadEntry: (
    entry: SelectedEntry,
  ) => Promise<
    | { readonly ok: true; readonly content: string }
    | { readonly ok: false; readonly error: string }
  >,
): Promise<ReadArchiveResult> {
  let detectedFormat: ImportFormat = requestedFormat;
  const conversations: ImportedConversation[] = [];
  const errors: string[] = [];

  for (const entry of selected) {
    const loaded = await loadEntry(entry);
    if (!loaded.ok) {
      errors.push(loaded.error);
      continue;
    }
    const { format, parsed } = parseEntryContent({
      content: loaded.content,
      kind: entry.kind,
      requestedFormat: detectedFormat,
      label: entry.entryPath,
    });
    if (detectedFormat === "auto" && format !== "auto") {
      detectedFormat = format;
    }
    conversations.push(...parsed.conversations);
    errors.push(...parsed.errors);
  }

  return { format: detectedFormat, conversations, errors };
}

async function readZipArchive(
  zipPath: string,
  requestedFormat: ImportFormat,
): Promise<ReadArchiveResult> {
  const listRes = await spawnAndCapture(["unzip", "-Z1", zipPath]);
  if (listRes.exitCode !== 0) {
    throw new ImportArchiveError(
      `Failed to list ZIP archive: ${listRes.stderr.trim() || listRes.stdout.trim()}`,
    );
  }
  const entryPaths = listRes.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const selected = selectRelevantEntries(entryPaths);
  if (selected.length === 0) {
    throw new ImportArchiveError(
      "ZIP archive contains no supported export files (conversations.json, conversations-*.json, MyActivity.json, or MyActivity.html)",
    );
  }

  return parseSelectedEntries(selected, requestedFormat, async (entry) => {
    const readRes = await spawnAndCapture([
      "unzip",
      "-p",
      zipPath,
      entry.entryPath,
    ]);
    if (readRes.exitCode !== 0) {
      return {
        ok: false,
        error: `Failed to read ${entry.entryPath}: ${readRes.stderr.trim() || "unzip failed"}`,
      };
    }
    return { ok: true, content: readRes.stdout };
  });
}

async function walkDirectory(
  rootDir: string,
  relPrefix: string,
  depth: number,
  out: string[],
): Promise<void> {
  if (depth > MAX_DIR_DEPTH) return;
  const fullDir = relPrefix === "" ? rootDir : path.join(rootDir, relPrefix);
  const entries = await readdir(fullDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIPPED_DIR_NAMES.has(entry.name)) continue;
    const rel = relPrefix === "" ? entry.name : `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      await walkDirectory(rootDir, rel, depth + 1, out);
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
}

async function readDirectoryArchive(
  dirPath: string,
  requestedFormat: ImportFormat,
): Promise<ReadArchiveResult> {
  const allRelPaths: string[] = [];
  await walkDirectory(dirPath, "", 0, allRelPaths);
  let selected = selectRelevantEntries(allRelPaths);
  if (selected.length === 0) {
    const topLevel = allRelPaths
      .filter((rel) => !rel.includes("/"))
      .sort(naturalCompare);
    const fallback: SelectedEntry[] = [];
    for (const rel of topLevel) {
      const ext = path.extname(rel).toLowerCase();
      if (ext === ".json") fallback.push({ entryPath: rel, kind: "json" });
      else if (ext === ".html" || ext === ".htm") {
        fallback.push({ entryPath: rel, kind: "html" });
      }
    }
    selected = fallback;
  }
  if (selected.length === 0) {
    throw new ImportArchiveError(
      `No supported export files found in directory: ${dirPath}`,
    );
  }

  return parseSelectedEntries(selected, requestedFormat, async (entry) => ({
    ok: true,
    content: await readFile(path.join(dirPath, entry.entryPath), "utf8"),
  }));
}

export async function readChatArchive(input: {
  readonly filePath: string;
  readonly format?: ImportFormat;
  readonly originalName?: string;
}): Promise<ReadArchiveResult> {
  const requestedFormat = input.format ?? "auto";
  const fileStat = await stat(input.filePath).catch(() => null);
  if (fileStat === null) {
    throw new ImportArchiveError(`Import path not found: ${input.filePath}`);
  }
  if (fileStat.isDirectory()) {
    return readDirectoryArchive(input.filePath, requestedFormat);
  }
  if (await isZipFile(input.filePath, input.originalName)) {
    return readZipArchive(input.filePath, requestedFormat);
  }
  const label = input.originalName ?? path.basename(input.filePath);
  const ext = path.extname(label).toLowerCase();
  const kind: "json" | "html" =
    ext === ".html" || ext === ".htm" ? "html" : "json";
  const content = await readFile(input.filePath, "utf8");
  const { format, parsed } = parseEntryContent({
    content,
    kind,
    requestedFormat,
    label,
  });
  return {
    format,
    conversations: parsed.conversations,
    errors: parsed.errors,
  };
}
