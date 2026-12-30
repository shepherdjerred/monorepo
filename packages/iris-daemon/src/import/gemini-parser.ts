import { z } from "zod";
import {
  firstNonEmpty,
  normalizeTitle,
  parseJsonArray,
  sha256Hex,
  toIsoFromString,
  type ImportedConversation,
  type ImportedMessage,
  type ParsedArchiveResult,
} from "#src/import/import-types.ts";

const FALLBACK_CLUSTER_WINDOW_MS = 10 * 60 * 1000;
const GEMINI_APP_URL_RE = /gemini\.google\.com\/app\/([a-f0-9]+)/iu;

const GeminiActivityRecordSchema = z.object({
  header: z.string().nullish(),
  title: z.string().nullish(),
  time: z.string().nullish(),
  products: z.array(z.string()).nullish(),
  safeHtmlItem: z.array(z.object({ html: z.string().nullish() })).nullish(),
  subtitles: z.array(z.object({ name: z.string().nullish() })).nullish(),
  details: z
    .array(z.object({ name: z.string().nullish(), url: z.string().nullish() }))
    .nullish(),
});

type GeminiActivityRecord = z.infer<typeof GeminiActivityRecordSchema>;

type GeminiTurnEntry = {
  readonly prompt: string;
  readonly response: string;
  readonly createdAt: string;
  readonly timestampMs: number;
  readonly chatId: string | null;
  readonly automated: boolean;
};

function extractGeminiChatIdFromText(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  const match = GEMINI_APP_URL_RE.exec(raw);
  return match?.[1] === undefined ? null : match[1].toLowerCase();
}

function extractGeminiChatId(record: GeminiActivityRecord): string | null {
  for (const detail of record.details ?? []) {
    const fromUrl = extractGeminiChatIdFromText(detail.url);
    if (fromUrl !== null) return fromUrl;
    const fromName = extractGeminiChatIdFromText(detail.name);
    if (fromName !== null) return fromName;
  }
  return null;
}

export function isAutomatedScheduledPrompt(prompt: string): boolean {
  const trimmed = prompt.trim();
  return (
    /^Live Prompt\s*<Automated scheduled action/iu.test(trimmed) ||
    /^<?Automated scheduled action execution:/iu.test(trimmed)
  );
}

function decodeCodePoint(raw: string, radix: number): string {
  const code = Number.parseInt(raw, radix);
  if (!Number.isInteger(code) || code < 0 || code > 0x10_ff_ff) return "";
  return String.fromCodePoint(code);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replaceAll("&nbsp;", " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll(/&#(\d+);/gu, (_match, dec: string) => decodeCodePoint(dec, 10))
    .replaceAll(/&#x([0-9a-fA-F]+);/gu, (_match, hex: string) =>
      decodeCodePoint(hex, 16),
    )
    .replaceAll("&amp;", "&");
}

export function stripHtmlToText(html: string): string {
  const withoutScripts = html
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/giu, "")
    .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/giu, "");
  const withBreaks = withoutScripts
    .replaceAll(/<br\s*\/?>/giu, "\n")
    .replaceAll(/<li\b[^>]*>/giu, "- ")
    .replaceAll(/<\/(p|div|li|h[1-6]|tr|blockquote|pre)>/giu, "\n");
  const withoutTags = withBreaks.replaceAll(/<[^>]+>/gu, "");
  return decodeHtmlEntities(withoutTags)
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

function isGeminiOrBardRecord(record: GeminiActivityRecord): boolean {
  return (
    /gemini|bard/iu.test(record.header ?? "") ||
    (record.products ?? []).some((prod) => /gemini|bard/iu.test(prod)) ||
    /^prompted\b/iu.test(record.title ?? "")
  );
}

function extractPromptFromTitle(rawTitle: string): string | null {
  const trimmed = rawTitle.trim();
  const prefixMatch = /^(?:prompted|asked)\s*:?\s*/iu.exec(trimmed);
  if (prefixMatch === null) return null;
  const rest = trimmed.slice(prefixMatch[0].length).trim();
  return rest === "" ? null : rest;
}

function extractResponseFromRecord(record: GeminiActivityRecord): string {
  const htmlChunks: string[] = [];
  for (const item of record.safeHtmlItem ?? []) {
    const raw = item.html ?? "";
    if (raw.trim() === "") continue;
    const text = stripHtmlToText(raw);
    if (text !== "") htmlChunks.push(text);
  }
  if (htmlChunks.length > 0) return htmlChunks.join("\n\n");

  const subtitleChunks: string[] = [];
  for (const sub of record.subtitles ?? []) {
    const cleaned = stripHtmlToText(sub.name ?? "");
    if (cleaned !== "" && !/^(?:gemini apps|bard)$/iu.test(cleaned)) {
      subtitleChunks.push(cleaned);
    }
  }
  return subtitleChunks.join("\n\n");
}

function buildClusterConversation(
  cluster: readonly GeminiTurnEntry[],
  options: {
    readonly externalId?: string;
    readonly archived: boolean;
  },
): ImportedConversation {
  const first = cluster[0];
  const last = cluster.at(-1);
  if (first === undefined || last === undefined) {
    throw new Error("Expected non-empty Gemini cluster");
  }
  const messages: ImportedMessage[] = [];
  let prevId: string | null = null;
  for (const [idx, entry] of cluster.entries()) {
    const userId = `gem-u-${String(idx + 1)}`;
    messages.push({
      id: userId,
      parentMessageId: prevId,
      role: "user",
      text: entry.prompt,
      createdAt: entry.createdAt,
    });
    prevId = userId;
    if (entry.response !== "") {
      const assistantId = `gem-a-${String(idx + 1)}`;
      messages.push({
        id: assistantId,
        parentMessageId: prevId,
        role: "assistant",
        text: entry.response,
        createdAt: entry.createdAt,
      });
      prevId = assistantId;
    }
  }
  const externalId =
    options.externalId ??
    `gemini-${sha256Hex(`${first.createdAt}\0${first.prompt}`).slice(0, 32)}`;
  return {
    externalSource: "gemini",
    externalId,
    title: normalizeTitle(first.prompt, "Gemini Conversation"),
    createdAt: first.createdAt,
    updatedAt: last.createdAt,
    archived: options.archived,
    messages,
  };
}

function compareGeminiEntries(a: GeminiTurnEntry, b: GeminiTurnEntry): number {
  return a.timestampMs === b.timestampMs
    ? a.prompt.localeCompare(b.prompt)
    : a.timestampMs - b.timestampMs;
}

function clusterUntaggedEntries(
  entries: readonly GeminiTurnEntry[],
): readonly ImportedConversation[] {
  const clusters: GeminiTurnEntry[][] = [];
  for (const entry of [...entries].sort(compareGeminiEntries)) {
    const current = clusters.at(-1);
    const prev = current?.at(-1);
    if (
      current === undefined ||
      prev === undefined ||
      entry.timestampMs - prev.timestampMs > FALLBACK_CLUSTER_WINDOW_MS
    ) {
      clusters.push([entry]);
    } else {
      current.push(entry);
    }
  }
  return clusters.map((cluster) =>
    buildClusterConversation(cluster, { archived: false }),
  );
}

function buildAutomatedConversations(
  entries: readonly GeminiTurnEntry[],
): readonly ImportedConversation[] {
  const seenIds = new Map<string, number>();
  return [...entries].sort(compareGeminiEntries).map((entry) => {
    const idSeed =
      entry.chatId === null
        ? `${entry.createdAt}\0${entry.prompt}`
        : `${entry.createdAt}\0${entry.chatId}\0${entry.prompt}`;
    const baseId = `gemini-auto-${sha256Hex(idSeed).slice(0, 32)}`;
    const count = (seenIds.get(baseId) ?? 0) + 1;
    seenIds.set(baseId, count);
    const externalId = count === 1 ? baseId : `${baseId}-${String(count)}`;
    return buildClusterConversation([entry], { externalId, archived: true });
  });
}

function clusterGeminiEntries(
  entries: readonly GeminiTurnEntry[],
): readonly ImportedConversation[] {
  if (entries.length === 0) return [];
  const automatedEntries: GeminiTurnEntry[] = [];
  const byChatId = new Map<string, GeminiTurnEntry[]>();
  const untaggedHuman: GeminiTurnEntry[] = [];

  for (const entry of entries) {
    if (entry.automated) {
      automatedEntries.push(entry);
    } else if (entry.chatId === null) {
      untaggedHuman.push(entry);
    } else {
      const existing = byChatId.get(entry.chatId);
      if (existing === undefined) byChatId.set(entry.chatId, [entry]);
      else existing.push(entry);
    }
  }

  const conversations: ImportedConversation[] = [
    ...buildAutomatedConversations(automatedEntries),
    ...[...byChatId.entries()].map(([chatId, group]) =>
      buildClusterConversation([...group].sort(compareGeminiEntries), {
        externalId: `gemini-app-${chatId}`,
        archived: false,
      }),
    ),
    ...clusterUntaggedEntries(untaggedHuman),
  ];

  conversations.sort((a, b) =>
    a.createdAt === b.createdAt
      ? a.externalId.localeCompare(b.externalId)
      : a.createdAt.localeCompare(b.createdAt),
  );
  return conversations;
}

export function parseGeminiActivityJson(
  rawJson: string,
  label = "MyActivity.json",
): ParsedArchiveResult {
  const parsedArray = parseJsonArray(rawJson, label);
  if (!parsedArray.ok) {
    return { conversations: [], errors: [parsedArray.error] };
  }
  const nowIso = new Date().toISOString();
  const entries: GeminiTurnEntry[] = [];
  const errors: string[] = [];

  for (const [idx, item] of parsedArray.items.entries()) {
    const parsed = GeminiActivityRecordSchema.safeParse(item);
    if (!parsed.success) {
      errors.push(`${label}[${String(idx)}]: invalid Gemini activity record`);
      continue;
    }
    const record = parsed.data;
    if (!isGeminiOrBardRecord(record)) continue;
    const response = extractResponseFromRecord(record);
    const extractedPrompt = extractPromptFromTitle(record.title ?? "");
    const fallbackPrompt = response === "" ? "" : firstNonEmpty(record.title);
    const prompt =
      extractedPrompt ?? (fallbackPrompt === "" ? null : fallbackPrompt);
    if (prompt === null) continue;
    const createdAt = toIsoFromString(record.time, nowIso);
    entries.push({
      prompt,
      response,
      createdAt,
      timestampMs: Date.parse(createdAt),
      chatId: extractGeminiChatId(record),
      automated: isAutomatedScheduledPrompt(prompt),
    });
  }

  return {
    conversations: clusterGeminiEntries(entries),
    errors,
  };
}

function parseTakeoutDateLine(rawLine: string): number | null {
  const normalized = rawLine
    .replaceAll(/[\u{00A0}\u{202F}]/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (normalized === "" || normalized.length > 64) return null;
  if (!/\d{4}/u.test(normalized) || !/\d{1,2}:\d{2}/u.test(normalized)) {
    return null;
  }
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function parseHtmlActivityCard(
  cardHtml: string,
  fallbackIso: string,
): GeminiTurnEntry | null {
  if (!/gemini|bard|prompted/iu.test(cardHtml)) return null;
  const bodyMatch =
    /<div[^>]*class="[^"]*content-cell[^"]*mdl-typography--body-1[^"]*"[^>]*>([\s\S]*?)<\/div>/iu.exec(
      cardHtml,
    );
  const text = stripHtmlToText(bodyMatch?.[1] ?? cardHtml);
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const promptIdx = lines.findIndex((line) =>
    /^(?:prompted|asked)\b/iu.test(line),
  );
  if (promptIdx === -1) return null;
  const prompt = extractPromptFromTitle(lines[promptIdx] ?? "");
  if (prompt === null) return null;

  let timestampMs: number | null = null;
  let responseStartIdx = promptIdx + 1;
  const nextLine = lines[promptIdx + 1];
  if (nextLine !== undefined) {
    const parsedTs = parseTakeoutDateLine(nextLine);
    if (parsedTs !== null) {
      timestampMs = parsedTs;
      responseStartIdx = promptIdx + 2;
    }
  }

  const captionMatch =
    /<div[^>]*class="[^"]*mdl-typography--caption[^"]*"[^>]*>([\s\S]*?)<\/div>/iu.exec(
      cardHtml,
    );
  const createdAt =
    timestampMs === null ? fallbackIso : new Date(timestampMs).toISOString();
  const response = lines.slice(responseStartIdx).join("\n").trim();
  return {
    prompt,
    response,
    createdAt,
    timestampMs: Date.parse(createdAt),
    chatId: extractGeminiChatIdFromText(captionMatch?.[1]),
    automated: isAutomatedScheduledPrompt(prompt),
  };
}

export function parseGeminiActivityHtml(rawHtml: string): ParsedArchiveResult {
  const nowIso = new Date().toISOString();
  const segments = rawHtml.includes("outer-cell")
    ? rawHtml.split(/<div[^>]*class="[^"]*outer-cell[^"]*"[^>]*>/iu).slice(1)
    : rawHtml.split(/<div[^>]*class="[^"]*content-cell[^"]*"[^>]*>/iu).slice(1);
  const entries: GeminiTurnEntry[] = [];
  for (const segment of segments) {
    const entry = parseHtmlActivityCard(segment, nowIso);
    if (entry !== null) entries.push(entry);
  }
  return {
    conversations: clusterGeminiEntries(entries),
    errors: [],
  };
}
