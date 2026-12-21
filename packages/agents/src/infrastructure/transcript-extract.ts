import { z } from "zod";
import type { TranscriptMessage } from "#shared/contract.ts";

const UnknownRecordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = UnknownRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringifyPayload(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

const ROLE_MAP = new Map<string, "user" | "assistant" | "tool">([
  ["user", "user"],
  ["assistant", "assistant"],
  ["model", "assistant"],
  ["tool", "tool"],
  ["function", "tool"],
]);

function normalizeRole(
  raw: string | null,
): "user" | "assistant" | "tool" | null {
  return raw === null ? null : (ROLE_MAP.get(raw.toLowerCase()) ?? null);
}

function pushMessage(
  out: TranscriptMessage[],
  entry: {
    readonly role: "user" | "assistant" | "tool";
    readonly text: string;
    readonly timestamp: string | null;
    readonly toolName?: string | null;
  },
): void {
  const trimmed = entry.text.trim();
  const hasTool = entry.toolName !== undefined && entry.toolName !== null;
  if (!hasTool && trimmed.length === 0) return;
  out.push({
    role: entry.role,
    text: trimmed,
    timestamp: entry.timestamp,
    ...(hasTool ? { toolName: entry.toolName } : {}),
  });
}

function extractFromTextBlock(
  rec: Readonly<Record<string, unknown>>,
): string | null {
  return (
    asString(rec["text"]) ??
    asString(rec["output_text"]) ??
    asString(rec["input_text"])
  );
}

function extractTextFromBlocks(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const block of value) {
    if (typeof block === "string") {
      parts.push(block);
      continue;
    }
    const rec = asRecord(block);
    const text = rec === null ? null : extractFromTextBlock(rec);
    if (text !== null) parts.push(text);
  }
  return parts.join("\n");
}

function extractToolCalls(
  toolCalls: readonly unknown[],
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  for (const call of toolCalls) {
    const rec = asRecord(call);
    if (rec === null) continue;
    const fn = asRecord(rec["function"]);
    const toolName =
      asString(fn?.["name"]) ?? asString(rec["name"]) ?? "tool_call";
    const args = fn?.["arguments"] ?? rec["arguments"];
    pushMessage(out, {
      role: "assistant",
      text: stringifyPayload(args),
      timestamp,
      toolName,
    });
  }
}

function extractFromMessageItem(
  item: unknown,
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  const rec = asRecord(item);
  if (rec === null) return;
  const itemType = asString(rec["type"]);
  if (itemType === "function_call") {
    pushMessage(out, {
      role: "assistant",
      text: stringifyPayload(rec["arguments"]),
      timestamp,
      toolName: asString(rec["name"]),
    });
    return;
  }
  if (itemType === "function_call_output") {
    pushMessage(out, {
      role: "tool",
      text: stringifyPayload(rec["output"]),
      timestamp,
      toolName: asString(rec["name"]),
    });
    return;
  }

  const role = normalizeRole(asString(rec["role"]));
  if (role === null) return;

  const content = rec["content"];
  if (typeof content === "string") {
    pushMessage(out, {
      role,
      text: content,
      timestamp,
      toolName: asString(rec["name"]),
    });
  } else if (Array.isArray(content)) {
    extractFromContentBlocks(role, content, timestamp, out);
  }

  if (Array.isArray(rec["parts"])) {
    extractFromGeminiParts(role, rec["parts"], timestamp, out);
  }
  if (Array.isArray(rec["tool_calls"])) {
    extractToolCalls(rec["tool_calls"], timestamp, out);
  }
}

function createTextFlusher(
  role: "user" | "assistant" | "tool",
  timestamp: string | null,
  out: TranscriptMessage[],
): { push: (text: string) => void; flush: () => void } {
  const parts: string[] = [];
  return {
    push(text: string): void {
      parts.push(text);
    },
    flush(): void {
      if (parts.length === 0) return;
      pushMessage(out, { role, text: parts.join("\n"), timestamp });
      parts.length = 0;
    },
  };
}

function extractFromContentBlocks(
  role: "user" | "assistant" | "tool",
  blocks: readonly unknown[],
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  const textBuffer = createTextFlusher(role, timestamp, out);
  for (const block of blocks) {
    if (typeof block === "string") {
      textBuffer.push(block);
      continue;
    }
    const rec = asRecord(block);
    if (rec === null) continue;
    const type = asString(rec["type"]);
    if (type === "tool_use") {
      textBuffer.flush();
      pushMessage(out, {
        role: "assistant",
        text: stringifyPayload(rec["input"]),
        timestamp,
        toolName: asString(rec["name"]) ?? "tool_use",
      });
    } else if (type === "tool_result") {
      textBuffer.flush();
      pushMessage(out, {
        role: "tool",
        text:
          extractTextFromBlocks(rec["content"]) ||
          stringifyPayload(rec["content"]),
        timestamp,
        toolName: asString(rec["name"]),
      });
    } else if (type !== "thinking") {
      const text = extractFromTextBlock(rec);
      if (text !== null) textBuffer.push(text);
    }
  }
  textBuffer.flush();
}

function extractFromGeminiParts(
  role: "user" | "assistant" | "tool",
  parts: readonly unknown[],
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  const textBuffer = createTextFlusher(role, timestamp, out);
  for (const part of parts) {
    const rec = asRecord(part);
    if (rec === null) continue;
    const text = asString(rec["text"]);
    if (text !== null && rec["thought"] !== true) textBuffer.push(text);
    const fnCall = asRecord(rec["functionCall"]);
    if (fnCall !== null) {
      textBuffer.flush();
      pushMessage(out, {
        role: "assistant",
        text: stringifyPayload(fnCall["args"]),
        timestamp,
        toolName: asString(fnCall["name"]) ?? "functionCall",
      });
    }
    const fnResp = asRecord(rec["functionResponse"]);
    if (fnResp !== null) {
      textBuffer.flush();
      pushMessage(out, {
        role: "tool",
        text: stringifyPayload(fnResp["response"]),
        timestamp,
        toolName: asString(fnResp["name"]),
      });
    }
  }
  textBuffer.flush();
}

function extractCandidateMessages(
  body: Readonly<Record<string, unknown>>,
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  const nestedResponse = asRecord(body["response"]);
  const candidates = body["candidates"] ?? nestedResponse?.["candidates"];
  if (!Array.isArray(candidates)) return;
  for (const candidate of candidates) {
    const rec = asRecord(candidate);
    const content = asRecord(rec?.["content"]);
    if (content !== null) extractFromMessageItem(content, timestamp, out);
  }
}

function extractRequestMessages(
  body: unknown,
  timestamp: string | null,
): TranscriptMessage[] {
  const out: TranscriptMessage[] = [];
  const rec = asRecord(body);
  if (rec === null) return out;

  if (Array.isArray(rec["messages"])) {
    for (const msg of rec["messages"]) {
      extractFromMessageItem(msg, timestamp, out);
    }
  }

  const input = rec["input"];
  if (typeof input === "string") {
    pushMessage(out, { role: "user", text: input, timestamp });
  } else if (Array.isArray(input)) {
    for (const item of input) extractFromMessageItem(item, timestamp, out);
  }

  const nestedRequest = asRecord(rec["request"]);
  const contents = rec["contents"] ?? nestedRequest?.["contents"];
  if (Array.isArray(contents)) {
    for (const item of contents) extractFromMessageItem(item, timestamp, out);
  }

  return out;
}

type SseAccumulator = {
  completedResponse: unknown;
  readonly textChunks: string[];
  activeToolName: string | null;
  readonly toolChunks: string[];
};

function flushSseTool(
  acc: SseAccumulator,
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  if (acc.activeToolName === null) return;
  pushMessage(out, {
    role: "assistant",
    text: acc.toolChunks.join(""),
    timestamp,
    toolName: acc.activeToolName,
  });
  acc.activeToolName = null;
  acc.toolChunks.length = 0;
}

function applyAnthropicDelta(
  delta: Readonly<Record<string, unknown>>,
  acc: SseAccumulator,
): void {
  const deltaType = asString(delta["type"]);
  if (deltaType === "text_delta") {
    const text = asString(delta["text"]);
    if (text !== null) acc.textChunks.push(text);
  } else if (deltaType === "input_json_delta") {
    const partial = asString(delta["partial_json"]);
    if (partial !== null) acc.toolChunks.push(partial);
  }
}

function applyChoiceDeltas(
  choices: readonly unknown[],
  acc: SseAccumulator,
): void {
  for (const choice of choices) {
    const delta = asRecord(asRecord(choice)?.["delta"]);
    const content = asString(delta?.["content"]);
    if (content !== null) acc.textChunks.push(content);
  }
}

function processSseEvent(
  rec: Readonly<Record<string, unknown>>,
  acc: SseAccumulator,
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  const type = asString(rec["type"]);
  if (type === "response.completed" || type === "response.done") {
    const resp = asRecord(rec["response"]);
    if (resp !== null) acc.completedResponse = resp;
    return;
  }
  if (type === "content_block_start") {
    const block = asRecord(rec["content_block"]);
    if (asString(block?.["type"]) === "tool_use") {
      flushSseTool(acc, timestamp, out);
      acc.activeToolName = asString(block?.["name"]) ?? "tool_use";
    }
    return;
  }
  if (type === "content_block_stop") {
    flushSseTool(acc, timestamp, out);
    return;
  }
  if (type === "content_block_delta") {
    const delta = asRecord(rec["delta"]);
    if (delta !== null) applyAnthropicDelta(delta, acc);
    return;
  }
  if (Array.isArray(rec["choices"])) {
    applyChoiceDeltas(rec["choices"], acc);
    return;
  }
  extractCandidateMessages(rec, timestamp, out);
}

function extractSseResponseMessages(
  events: readonly unknown[],
  timestamp: string | null,
  out: TranscriptMessage[],
): void {
  const acc: SseAccumulator = {
    completedResponse: undefined,
    textChunks: [],
    activeToolName: null,
    toolChunks: [],
  };
  for (const event of events) {
    const rec = asRecord(event);
    if (rec !== null) processSseEvent(rec, acc, timestamp, out);
  }
  flushSseTool(acc, timestamp, out);
  if (acc.completedResponse !== undefined) {
    extractResponseMessages(acc.completedResponse, timestamp, out);
  } else if (acc.textChunks.length > 0) {
    pushMessage(out, {
      role: "assistant",
      text: acc.textChunks.join(""),
      timestamp,
    });
  }
}

function extractResponseMessages(
  body: unknown,
  timestamp: string | null,
  out: TranscriptMessage[] = [],
): TranscriptMessage[] {
  if (Array.isArray(body)) {
    extractSseResponseMessages(body, timestamp, out);
    return out;
  }
  const rec = asRecord(body);
  if (rec === null) return out;

  const type = asString(rec["type"]);
  const nested = asRecord(rec["response"]);
  if (
    nested !== null &&
    (type === "response.completed" || type === "response.done")
  ) {
    return extractResponseMessages(nested, timestamp, out);
  }
  if (Array.isArray(rec["content"])) {
    extractFromContentBlocks("assistant", rec["content"], timestamp, out);
  }
  if (Array.isArray(rec["output"])) {
    for (const item of rec["output"])
      extractFromMessageItem(item, timestamp, out);
  }
  if (Array.isArray(rec["choices"])) {
    for (const choice of rec["choices"]) {
      const message = asRecord(asRecord(choice)?.["message"]);
      if (message !== null) extractFromMessageItem(message, timestamp, out);
    }
  }
  extractCandidateMessages(rec, timestamp, out);
  return out;
}

function sameMessageContent(left: TranscriptMessage, right: TranscriptMessage) {
  return (
    left.role === right.role &&
    left.text === right.text &&
    (left.toolName ?? null) === (right.toolName ?? null)
  );
}

/** Extracts normalized user/assistant/tool messages from one `ArchiveEnvelope`. */
export function extractArchiveEnvelopeTurn(envelope: unknown): {
  readonly requestMessages: TranscriptMessage[];
  readonly responseMessages: TranscriptMessage[];
} {
  const rec = asRecord(envelope);
  if (rec === null) return { requestMessages: [], responseMessages: [] };
  const startedAt = asString(rec["startedAt"]);
  const endedAt = asString(rec["endedAt"]) ?? startedAt;
  return {
    requestMessages: extractRequestMessages(rec["requestBody"], startedAt),
    responseMessages: extractResponseMessages(rec["responseBody"], endedAt),
  };
}

/** Appends a chronological turn's messages while stripping duplicated prefixes. */
export function appendTurnMessages(
  accumulated: TranscriptMessage[],
  turn: {
    readonly requestMessages: readonly TranscriptMessage[];
    readonly responseMessages: readonly TranscriptMessage[];
  },
): void {
  let overlap = 0;
  const maxOverlap = Math.min(accumulated.length, turn.requestMessages.length);
  while (overlap < maxOverlap) {
    const prev = accumulated[overlap];
    const next = turn.requestMessages[overlap];
    if (
      prev === undefined ||
      next === undefined ||
      !sameMessageContent(prev, next)
    ) {
      break;
    }
    overlap += 1;
  }
  accumulated.push(
    ...turn.requestMessages.slice(overlap),
    ...turn.responseMessages,
  );
}
