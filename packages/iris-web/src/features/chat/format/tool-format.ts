import { z } from "zod";

export function formatActivityDuration(durationMs: number): string {
  const clamped = Math.max(0, durationMs);
  if (clamped === 0) return "0s";
  const totalSeconds = Math.max(1, Math.round(clamped / 1000));
  if (totalSeconds < 60) return `${String(totalSeconds)}s`;
  const mins = Math.floor(totalSeconds / 60);
  const rem = totalSeconds % 60;
  return rem === 0 ? `${String(mins)}m` : `${String(mins)}m ${String(rem)}s`;
}

const SERVER_PREFIX_RE = /^server:/iu;
const RAW_SEARCH_IDENT_RE = /^[\w.-]*search[\w.-]*$/iu;
const STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style>/giu;
const HTML_TAG_RE = /<[^>]+>/gu;
const QUERIES_KEY_RE =
  /"(?:web_search_queries|webSearchQueries|search_queries|queries)"\s*:\s*\[([^\]]*)\]/u;
const QUOTED_STRING_RE = /"((?:\\.|[^"\\])*)"/gu;
const RecordSchema = z.record(z.string(), z.unknown());

export function normalizeToolDisplayName(rawName: string): string {
  const cleaned = rawName.trim().replace(/^(?:Ran|Running)\s+/u, "");
  const hasServerPrefix = SERVER_PREFIX_RE.test(cleaned);
  const withoutPrefix = hasServerPrefix
    ? cleaned.replace(SERVER_PREFIX_RE, "")
    : cleaned;
  const colonIdx = withoutPrefix.indexOf(":");
  const head = (
    colonIdx === -1 ? withoutPrefix : withoutPrefix.slice(0, colonIdx)
  ).trim();
  const tail = colonIdx === -1 ? "" : withoutPrefix.slice(colonIdx + 1).trim();
  const isRawSearch = hasServerPrefix
    ? /search/iu.test(head)
    : RAW_SEARCH_IDENT_RE.test(head);
  if (!isRawSearch) return cleaned;
  return tail === "" ? "Web search" : `Web search: ${tail}`;
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim() !== "") {
      out.push(item.trim());
    }
  }
  return out;
}

function stripHtmlAndStyles(raw: string): string {
  return raw
    .replaceAll(STYLE_BLOCK_RE, " ")
    .replace(/<style\b[\s\S]*$/iu, " ")
    .replaceAll(HTML_TAG_RE, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

function readSearchSuggestionsHtml(
  record: Readonly<Record<string, unknown>>,
): string | null {
  const suggestions = record["search_suggestions"];
  if (typeof suggestions === "string") return suggestions;
  const nested = RecordSchema.safeParse(suggestions);
  if (nested.success) {
    const rendered =
      nested.data["rendered_content"] ?? nested.data["renderedContent"];
    if (typeof rendered === "string") return rendered;
  }
  return null;
}

function summarizeSearchRecord(
  record: Readonly<Record<string, unknown>>,
  suggestionsHtml: string,
): string {
  let queries: string[] = [];
  for (const key of [
    "web_search_queries",
    "webSearchQueries",
    "search_queries",
    "queries",
  ]) {
    const list = extractStringArray(record[key]);
    if (list.length > 0) {
      queries = list;
      break;
    }
  }
  let count = 0;
  for (const key of [
    "grounding_chunks",
    "groundingChunks",
    "results",
    "sources",
  ]) {
    const val = record[key];
    if (Array.isArray(val) && val.length > 0) {
      count = val.length;
      break;
    }
  }
  const countSuffix =
    count > 0
      ? ` (${String(count)} ${count === 1 ? "source" : "sources"})`
      : "";
  if (queries.length > 0) {
    return `Searched: ${queries.join(" · ")}${countSuffix}`;
  }
  const stripped = stripHtmlAndStyles(suggestionsHtml);
  if (stripped !== "") {
    const clipped =
      stripped.length > 180 ? `${stripped.slice(0, 179)}…` : stripped;
    return `Search suggestions: ${clipped}${countSuffix}`;
  }
  return `Web search completed${countSuffix}.`;
}

export function sanitizeToolOutputPreview(preview: string): string {
  if (!preview.includes("search_suggestions")) return preview;
  const trimmed = preview.trim();
  if (!trimmed.startsWith("{")) return preview;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const rec = RecordSchema.safeParse(parsed);
    if (rec.success) {
      const html = readSearchSuggestionsHtml(rec.data);
      if (html !== null && /<style\b|<[a-z][\s\S]*>/iu.test(html)) {
        return summarizeSearchRecord(rec.data, html);
      }
    }
    return preview;
  } catch {
    if (!/<style\b/iu.test(trimmed)) return preview;
    const match = QUERIES_KEY_RE.exec(trimmed);
    if (match?.[1] !== undefined) {
      const queries = [...match[1].matchAll(QUOTED_STRING_RE)]
        .map((m) => m[1]?.trim() ?? "")
        .filter((q) => q !== "");
      if (queries.length > 0) return `Searched: ${queries.join(" · ")}`;
    }
    return "Web search completed (search suggestions HTML omitted).";
  }
}
