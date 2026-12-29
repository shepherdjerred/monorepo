import { z } from "zod";

const UnknownRecordSchema = z.record(z.string(), z.unknown());

const GROUNDING_NOISE_KEYS = [
  "search_suggestions",
  "searchEntryPoint",
  "search_entry_point",
  "renderedContent",
  "rendered_content",
] as const;

const SEARCH_METADATA_KEYS = [
  "web_search_queries",
  "webSearchQueries",
  "grounding_chunks",
  "groundingChunks",
  "results",
  "groundingMetadata",
  "grounding_metadata",
] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = UnknownRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function extractSearchQuery(record: Record<string, unknown>): string {
  const direct = readTrimmedString(record["query"]);
  if (direct !== "") return direct;
  const shortKey = readTrimmedString(record["q"]);
  if (shortKey !== "") return shortKey;
  const queries = record["queries"];
  if (Array.isArray(queries)) {
    for (const item of queries) {
      const candidate = readTrimmedString(item);
      if (candidate !== "") return candidate;
    }
  }
  return "";
}

export function summarizeProviderToolInput(
  toolName: string,
  input: unknown,
): {
  readonly summary: string;
  readonly record: Record<string, unknown>;
} {
  const record = asRecord(input) ?? {};
  if (toolName.toLowerCase().includes("search")) {
    const query = extractSearchQuery(record);
    return {
      summary:
        query === ""
          ? "Web search"
          : `Web search: ${query.length > 64 ? `${query.slice(0, 61)}…` : query}`,
      record,
    };
  }
  return { summary: toolName, record };
}

function collectMetadataRecords(
  root: Record<string, unknown>,
): readonly Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [root];
  for (const key of ["groundingMetadata", "grounding_metadata"] as const) {
    const nested = asRecord(root[key]);
    if (nested !== null) records.push(nested);
  }
  return records;
}

function hasAnyKey(
  records: readonly Record<string, unknown>[],
  keys: readonly string[],
): boolean {
  return records.some((rec) => keys.some((key) => key in rec));
}

function collectArrayValues(
  records: readonly Record<string, unknown>[],
  keys: readonly string[],
): readonly unknown[] {
  const out: unknown[] = [];
  for (const rec of records) {
    for (const key of keys) {
      const parsed = z.array(z.unknown()).safeParse(rec[key]);
      if (parsed.success) out.push(...parsed.data);
    }
  }
  return out;
}

function extractSearchQueries(
  records: readonly Record<string, unknown>[],
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of collectArrayValues(records, [
    "web_search_queries",
    "webSearchQueries",
  ])) {
    const q = readTrimmedString(entry);
    if (q !== "" && !seen.has(q)) {
      seen.add(q);
      out.push(q);
    }
  }
  return out;
}

function formatSourceEntry(entry: unknown): string | null {
  const rec = asRecord(entry);
  if (rec === null) return null;
  const target = asRecord(rec["web"]) ?? rec;
  const title = readTrimmedString(target["title"]);
  const url =
    readTrimmedString(target["url"]) || readTrimmedString(target["uri"]);
  if (title !== "" && url !== "") return `- ${title} (${url})`;
  if (title !== "") return `- ${title}`;
  if (url !== "") return `- ${url}`;
  return null;
}

function extractSearchSources(
  records: readonly Record<string, unknown>[],
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of collectArrayValues(records, [
    "grounding_chunks",
    "groundingChunks",
    "results",
  ])) {
    const line = formatSourceEntry(entry);
    if (line !== null && !seen.has(line)) {
      seen.add(line);
      out.push(line);
    }
  }
  return out;
}

export function formatProviderToolPreview(
  toolName: string,
  output: unknown,
): string {
  const isSearchTool = toolName.toLowerCase().includes("search");
  if (output === undefined || output === null) {
    return isSearchTool ? "Search completed." : "{}";
  }
  if (typeof output === "string") {
    return isSearchTool && output.trim() === "" ? "Search completed." : output;
  }
  const record = asRecord(output);
  if (record === null) {
    return JSON.stringify(output, null, 2);
  }
  const records = collectMetadataRecords(record);
  const isGroundingOutput =
    hasAnyKey(records, GROUNDING_NOISE_KEYS) ||
    (isSearchTool &&
      (hasAnyKey(records, SEARCH_METADATA_KEYS) ||
        Object.keys(record).length === 0));

  if (!isGroundingOutput) {
    return JSON.stringify(record, null, 2);
  }

  const queries = extractSearchQueries(records);
  const sources = extractSearchSources(records);
  const sections: string[] = [];
  if (queries.length > 0) {
    sections.push(`Queries: ${queries.join(", ")}`);
  }
  if (sources.length > 0) {
    sections.push(`Sources:\n${sources.slice(0, 12).join("\n")}`);
  }
  return sections.length > 0 ? sections.join("\n") : "Search completed.";
}
