import { z } from "zod";
import type { TranscriptMessage } from "#shared/contract.ts";

const UnknownRecordSchema = z.record(z.string(), z.unknown());

export function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = UnknownRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

type SseAccumulator = {
  completedResponse: unknown;
  readonly textChunks: string[];
  activeToolName: string | null;
  readonly toolChunks: string[];
};

export type SseExtractionCallbacks = {
  readonly pushMessage: (
    out: TranscriptMessage[],
    entry: {
      readonly role: "user" | "assistant" | "tool";
      readonly text: string;
      readonly timestamp: string | null;
      readonly toolName?: string | null;
    },
  ) => void;
  readonly extractCandidateMessages: (
    body: Readonly<Record<string, unknown>>,
    timestamp: string | null,
    out: TranscriptMessage[],
  ) => void;
  readonly extractResponseMessages: (
    body: unknown,
    timestamp: string | null,
    out: TranscriptMessage[],
  ) => TranscriptMessage[];
};

type SseContext = {
  readonly timestamp: string | null;
  readonly out: TranscriptMessage[];
  readonly callbacks: SseExtractionCallbacks;
};

function flushSseTool(acc: SseAccumulator, ctx: SseContext): void {
  if (acc.activeToolName === null) return;
  ctx.callbacks.pushMessage(ctx.out, {
    role: "assistant",
    text: acc.toolChunks.join(""),
    timestamp: ctx.timestamp,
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
  ctx: SseContext,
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
      flushSseTool(acc, ctx);
      acc.activeToolName = asString(block?.["name"]) ?? "tool_use";
    }
    return;
  }
  if (type === "content_block_stop") {
    flushSseTool(acc, ctx);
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
  ctx.callbacks.extractCandidateMessages(rec, ctx.timestamp, ctx.out);
}

export function extractSseResponseMessages(
  events: readonly unknown[],
  timestamp: string | null,
  out: TranscriptMessage[],
  callbacks: SseExtractionCallbacks,
): void {
  const acc: SseAccumulator = {
    completedResponse: undefined,
    textChunks: [],
    activeToolName: null,
    toolChunks: [],
  };
  const ctx: SseContext = { timestamp, out, callbacks };
  for (const event of events) {
    const rec = asRecord(event);
    if (rec !== null) processSseEvent(rec, acc, ctx);
  }
  flushSseTool(acc, ctx);
  if (acc.completedResponse !== undefined) {
    callbacks.extractResponseMessages(acc.completedResponse, timestamp, out);
  } else if (acc.textChunks.length > 0) {
    callbacks.pushMessage(out, {
      role: "assistant",
      text: acc.textChunks.join(""),
      timestamp,
    });
  }
}
