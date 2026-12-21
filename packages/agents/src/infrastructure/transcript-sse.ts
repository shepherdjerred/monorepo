import { z } from "zod";
import type { TranscriptMessage } from "#shared/contract.ts";

const UnknownRecordSchema = z.record(z.string(), z.unknown());
const UnknownArraySchema = z.array(z.unknown());

export function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = UnknownRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function extractSseEvents(body: unknown): readonly unknown[] | null {
  const direct = UnknownArraySchema.safeParse(body);
  if (direct.success) return direct.data;
  const rec = asRecord(body);
  if (rec?.["sse"] === true) {
    const wrapped = UnknownArraySchema.safeParse(rec["events"]);
    if (wrapped.success) return wrapped.data;
  }
  return null;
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

function flushSseText(acc: SseAccumulator, ctx: SseContext): void {
  if (acc.textChunks.length === 0) return;
  ctx.callbacks.pushMessage(ctx.out, {
    role: "assistant",
    text: acc.textChunks.join(""),
    timestamp: ctx.timestamp,
  });
  acc.textChunks.length = 0;
}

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
      flushSseText(acc, ctx);
      flushSseTool(acc, ctx);
      acc.activeToolName = asString(block?.["name"]) ?? "tool_use";
    }
    return;
  }
  if (type === "content_block_stop") {
    flushSseText(acc, ctx);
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
  if (acc.completedResponse === undefined) {
    flushSseText(acc, ctx);
  } else {
    callbacks.extractResponseMessages(acc.completedResponse, timestamp, out);
  }
}
