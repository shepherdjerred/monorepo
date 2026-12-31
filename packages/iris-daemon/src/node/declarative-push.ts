import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { MessagePart } from "@shepherdjerred/iris-protocol/messages";

export const DEFAULT_PUBLIC_ORIGIN = "https://jobs.tailnet-1a49.ts.net";
export const PUSH_SNIPPET_MAX_LEN = 160;

const WEB_PUSH_DECLARATIVE_MAGIC = 8030;
const MAX_TITLE_CHARS = 120;
const MAX_BODY_CHARS = 240;
const MAX_TAG_CHARS = 128;
const MAX_PLAINTEXT_BYTES = 3800;

export type WebPushPayload = {
  readonly title: string;
  readonly body: string;
  readonly url?: string;
  readonly tag?: string;
  readonly badge?: number;
  readonly urgency?: "high" | "normal";
};

type EnvelopeParts = {
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly navigate: string;
  readonly icon: string;
  readonly tag: string | undefined;
  readonly badge: number | undefined;
};

export function extractMessageText(parts: readonly MessagePart[]): string {
  return parts
    .filter((part) => part.type === "text")
    .map((part) => part.text.trim())
    .filter((text) => text !== "")
    .join("\n");
}

export function formatPushReplySnippet(
  raw: string,
  maxLen = PUSH_SNIPPET_MAX_LEN,
): string {
  const cleaned = raw
    .replaceAll(/```[\s\S]*?```/gu, " [code] ")
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replaceAll(/^[ \t]*#{1,6}(?:[ \t]+|$)/gmu, "")
    .replaceAll("~~", "")
    .replaceAll("`", "")
    .replaceAll(/(?<=\S)\*+|\*+(?=\S)/gu, "")
    .replaceAll(/(?<![\p{L}\p{N}])_+(?=\S)|(?<=\S)_+(?![\p{L}\p{N}])/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (cleaned === "" || maxLen <= 0) return "";
  if (cleaned.length <= maxLen) return cleaned;
  let truncated = cleaned.slice(0, maxLen - 1);
  if (cleaned[maxLen - 1] !== " ") {
    const lastSpace = truncated.lastIndexOf(" ");
    if (lastSpace >= maxLen * 0.6) truncated = truncated.slice(0, lastSpace);
  }
  return `${truncated.replace(/[\s,.;:!?\-–—]+$/u, "")}…`;
}

function normalizePublicOrigin(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return DEFAULT_PUBLIC_ORIGIN;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && parsed.origin !== "null") {
      return parsed.origin;
    }
  } catch {
    // Fall back to default HTTPS origin when publicOrigin is malformed.
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

function resolveNavigateUrl(rawUrl: string, origin: string): string {
  try {
    const parsed = new URL(rawUrl, origin);
    if (parsed.origin === origin) return parsed.href;
  } catch {
    // Fall back to app root on malformed or cross-origin URLs.
  }
  return new URL("/", origin).href;
}

function normalizeBadge(badge: number | undefined): number | undefined {
  if (badge === undefined || !Number.isFinite(badge)) return undefined;
  return Math.max(0, Math.trunc(badge));
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", {
  granularity: "grapheme",
});

function splitGraphemes(value: string): string[] {
  const segments: string[] = [];
  for (const { segment } of GRAPHEME_SEGMENTER.segment(value)) {
    segments.push(segment);
  }
  return segments;
}

function truncateGraphemes(value: string, maxChars: number): string {
  const chars = splitGraphemes(value);
  if (chars.length <= maxChars) return value;
  if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join("");
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function encodeEnvelope(parts: EnvelopeParts): string {
  return JSON.stringify({
    web_push: WEB_PUSH_DECLARATIVE_MAGIC,
    notification: {
      title: parts.title,
      body: parts.body,
      navigate: parts.navigate,
      icon: parts.icon,
      ...(parts.tag === undefined ? {} : { tag: parts.tag }),
      ...(parts.badge === undefined ? {} : { app_badge: parts.badge }),
      mutable: false,
    },
    title: parts.title,
    body: parts.body,
    url: parts.url,
    ...(parts.tag === undefined ? {} : { tag: parts.tag }),
    ...(parts.badge === undefined ? {} : { badge: parts.badge }),
  });
}

function fitWithinByteBudget(initial: EnvelopeParts): string {
  let current = initial;
  let encoded = encodeEnvelope(current);
  let bodyLen = splitGraphemes(current.body).length;
  while (
    Buffer.byteLength(encoded, "utf8") > MAX_PLAINTEXT_BYTES &&
    bodyLen > 0
  ) {
    bodyLen = Math.floor(bodyLen / 2);
    current = { ...current, body: truncateGraphemes(initial.body, bodyLen) };
    encoded = encodeEnvelope(current);
  }
  let titleLen = splitGraphemes(current.title).length;
  while (
    Buffer.byteLength(encoded, "utf8") > MAX_PLAINTEXT_BYTES &&
    titleLen > 1
  ) {
    titleLen = Math.floor(titleLen / 2);
    current = {
      ...current,
      title: truncateGraphemes(initial.title, titleLen),
    };
    encoded = encodeEnvelope(current);
  }
  return encoded;
}

export function serializeDeclarativeWebPushPayload(
  payload: WebPushPayload,
  publicOrigin: string = DEFAULT_PUBLIC_ORIGIN,
): string {
  const origin = normalizePublicOrigin(publicOrigin);
  const rawUrl =
    payload.url !== undefined && payload.url.trim() !== "" ? payload.url : "/";
  const navigate = resolveNavigateUrl(rawUrl, origin);
  const icon = new URL("/icon-192.png", origin).href;
  const rawTitle = payload.title.trim();
  const title = truncateGraphemes(
    rawTitle === "" ? "Iris" : rawTitle,
    MAX_TITLE_CHARS,
  );
  const body = truncateGraphemes(payload.body, MAX_BODY_CHARS);
  const tag =
    payload.tag === undefined
      ? undefined
      : truncateGraphemes(payload.tag, MAX_TAG_CHARS);
  const badge = normalizeBadge(payload.badge);
  return fitWithinByteBudget({
    title,
    body,
    url: rawUrl,
    navigate,
    icon,
    tag,
    badge,
  });
}

export function buildInteractivePushPayload(
  event: StreamEvent,
  sessionUrl: (sessionId: string) => string,
): WebPushPayload | null {
  if (event.type === "question_requested") {
    const rawTitle = event.question.title?.trim();
    const firstQuestion = event.question.questions[0]?.question ?? "";
    const snippet = formatPushReplySnippet(firstQuestion, PUSH_SNIPPET_MAX_LEN);
    return {
      title:
        rawTitle !== undefined && rawTitle !== ""
          ? rawTitle
          : "Iris has a question",
      body: snippet === "" ? "Tap to answer Iris's question." : snippet,
      url: sessionUrl(event.sessionId),
      tag: `question:${event.question.id}`,
      urgency: "high",
    };
  }
  if (
    event.type === "plan_updated" &&
    event.plan.status === "awaiting_approval"
  ) {
    const count = event.plan.steps.length;
    return {
      title: `Review plan: ${event.plan.title}`,
      body: `${String(count)} ${count === 1 ? "step" : "steps"} awaiting approval`,
      url: sessionUrl(event.sessionId),
      tag: `plan:${event.plan.id}`,
      urgency: "high",
    };
  }
  return null;
}
