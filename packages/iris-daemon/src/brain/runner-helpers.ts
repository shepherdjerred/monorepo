import type { MessageSource } from "@shepherdjerred/iris-protocol/messages";
import type { AttachmentInput } from "@shepherdjerred/iris-protocol/sessions";
import type { IrisUiStreamExtractor } from "@shepherdjerred/iris-ui/stream-extractor";
import {
  formatProviderToolPreview,
  summarizeProviderToolInput,
} from "#src/brain/provider-tool-format.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type QueuedSteerEntry = {
  readonly id: string;
  readonly text: string;
  readonly attachments: readonly AttachmentInput[];
  readonly clientTempId: string;
  readonly source: MessageSource;
};

export type RunHandle = {
  readonly streamId: string;
  messageId: string;
  readonly producedMessageIds: string[];
  readonly controller: AbortController;
  readonly steeringQueue: QueuedSteerEntry[];
};

export async function emitExtractedChunks(
  store: FileSqliteSessionStore,
  sessionId: string,
  run: RunHandle,
  chunks: ReturnType<IrisUiStreamExtractor["push"]>,
): Promise<void> {
  for (const chunk of chunks) {
    const now = new Date().toISOString();
    const base = {
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      streamId: run.streamId,
      timestamp: now,
      messageId: run.messageId,
      partId: chunk.partId,
    };
    await store.appendEvent(
      chunk.kind === "text"
        ? { ...base, type: "text_delta", delta: chunk.delta, done: false }
        : {
            ...base,
            type: "ui_widget_patch",
            widgetId: chunk.widgetId,
            revision: chunk.revision,
            status: chunk.status,
            sourceCode: chunk.sourceCode,
            ...(chunk.compiledCode === undefined
              ? {}
              : { compiledCode: chunk.compiledCode }),
            fallbackMarkdown: chunk.fallbackMarkdown,
            ...(chunk.errorMessage === undefined
              ? {}
              : { errorMessage: chunk.errorMessage }),
          },
    );
  }
}

type PendingProviderTool = {
  readonly startedAt: number;
  readonly toolName: string;
};

type StreamPartState = {
  lastMessageId: string;
  stepIdx: number;
  hasEmittedText: boolean;
  needsStepBreak: boolean;
  readonly seenSources: Set<string>;
  readonly emittedReasoningIds: Set<string>;
  readonly providerTools: Map<string, PendingProviderTool>;
};

type MinimalStreamPart = {
  readonly type: string;
  readonly id?: string;
  readonly text?: string;
  readonly error?: unknown;
  readonly sourceType?: string;
  readonly url?: string;
  readonly title?: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly providerExecuted?: boolean;
};

type StreamConsumeOptions = {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly run: RunHandle;
  readonly getExtractor: () => IrisUiStreamExtractor;
};

async function closePendingProviderTools(
  opts: StreamConsumeOptions,
  state: StreamPartState,
): Promise<void> {
  if (state.providerTools.size === 0) return;
  const now = new Date().toISOString();
  for (const [toolCallId, pending] of state.providerTools) {
    state.providerTools.delete(toolCallId);
    await opts.store.appendEvent({
      seq: opts.store.nextSeq(opts.sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: opts.sessionId,
      streamId: opts.run.streamId,
      timestamp: now,
      type: "tool_result",
      messageId: opts.run.messageId,
      toolCallId,
      state: "output_available",
      preview: "Search completed.",
      truncatedBytes: 0,
      durationMs: Math.max(0, Date.now() - pending.startedAt),
    });
  }
}

function reasoningPartId(
  part: MinimalStreamPart,
  state: StreamPartState,
): string {
  const rawId = part.id?.trim();
  return rawId !== undefined && rawId !== ""
    ? `reason-${String(state.stepIdx)}-${rawId.slice(0, 24)}`
    : `reason-${String(state.stepIdx)}`;
}

async function handleProviderToolPart(
  opts: StreamConsumeOptions,
  part: MinimalStreamPart,
  state: StreamPartState,
): Promise<boolean> {
  if (part.providerExecuted !== true || part.toolCallId === undefined) {
    return false;
  }
  const { store, sessionId, run } = opts;
  const now = new Date().toISOString();
  if (part.type === "tool-call" && part.toolName !== undefined) {
    const info = summarizeProviderToolInput(part.toolName, part.input);
    state.providerTools.set(part.toolCallId, {
      startedAt: Date.now(),
      toolName: part.toolName,
    });
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      streamId: run.streamId,
      timestamp: now,
      type: "tool_call",
      messageId: run.messageId,
      partId: `tool-${part.toolCallId}`,
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      summary: info.summary,
      input: info.record,
    });
    return true;
  }
  if (part.type === "tool-result") {
    const pending = state.providerTools.get(part.toolCallId);
    state.providerTools.delete(part.toolCallId);
    const toolName = part.toolName ?? pending?.toolName ?? "";
    const rawPreview = formatProviderToolPreview(toolName, part.output);
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      streamId: run.streamId,
      timestamp: now,
      type: "tool_result",
      messageId: run.messageId,
      toolCallId: part.toolCallId,
      state: "output_available",
      preview: rawPreview.slice(0, 2000),
      truncatedBytes: Math.max(0, rawPreview.length - 2000),
      ...(pending === undefined
        ? {}
        : { durationMs: Date.now() - pending.startedAt }),
    });
    return true;
  }
  return false;
}

async function emitReasoningDelta(
  opts: StreamConsumeOptions,
  partId: string,
  delta: string,
  done: boolean,
): Promise<void> {
  const { store, sessionId, run } = opts;
  await store.appendEvent({
    seq: store.nextSeq(sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId,
    streamId: run.streamId,
    timestamp: new Date().toISOString(),
    type: "reasoning_delta",
    messageId: run.messageId,
    partId,
    delta,
    done,
  });
}

const TRACKING_PARAM_RE = /^(?:utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref_src$)/iu;

export function normalizeSourceUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const toDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      if (TRACKING_PARAM_RE.test(key)) toDelete.push(key);
    }
    for (const key of toDelete) parsed.searchParams.delete(key);
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.slice(0, -1);
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

async function handleReasoningOrSourcePart(
  opts: StreamConsumeOptions,
  part: MinimalStreamPart,
  state: StreamPartState,
): Promise<boolean> {
  const { store, sessionId, run } = opts;
  if (part.type === "reasoning-delta" && part.text !== undefined) {
    const id = reasoningPartId(part, state);
    if (
      part.text === "" ||
      (!state.emittedReasoningIds.has(id) && part.text.trim() === "")
    ) {
      return true;
    }
    state.emittedReasoningIds.add(id);
    await emitReasoningDelta(opts, id, part.text, false);
    return true;
  }
  if (part.type === "reasoning-end") {
    const id = reasoningPartId(part, state);
    if (state.emittedReasoningIds.has(id)) {
      await emitReasoningDelta(opts, id, "", true);
    }
    return true;
  }
  if (
    part.type === "source" &&
    part.sourceType === "url" &&
    part.url !== undefined &&
    /^https?:\/\//iu.test(part.url)
  ) {
    const normalized = normalizeSourceUrl(part.url);
    if (state.seenSources.has(normalized)) return true;
    state.seenSources.add(normalized);
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      streamId: run.streamId,
      timestamp: new Date().toISOString(),
      type: "source_url",
      messageId: run.messageId,
      partId: `src-${String(state.seenSources.size)}`,
      url: normalized,
      ...(part.title === undefined || part.title.trim() === ""
        ? {}
        : { title: part.title.trim() }),
    });
    return true;
  }
  return false;
}

function resetStepStateForMessage(
  state: StreamPartState,
  messageId: string,
): void {
  if (messageId === state.lastMessageId) return;
  state.lastMessageId = messageId;
  state.stepIdx = 0;
  state.hasEmittedText = false;
  state.needsStepBreak = false;
  state.seenSources.clear();
  state.emittedReasoningIds.clear();
}

async function handleAssistantStreamPart(
  opts: StreamConsumeOptions,
  part: MinimalStreamPart,
  state: StreamPartState,
): Promise<void> {
  const { store, sessionId, run } = opts;
  resetStepStateForMessage(state, run.messageId);
  if (part.type === "error") {
    throw part.error instanceof Error
      ? part.error
      : new Error(String(part.error));
  }
  if (part.type === "start-step") {
    await closePendingProviderTools(opts, state);
    if (state.hasEmittedText) state.needsStepBreak = true;
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      streamId: run.streamId,
      timestamp: new Date().toISOString(),
      type: "step_start",
      messageId: run.messageId,
      partId: `step-${String(state.stepIdx)}`,
      stepIndex: state.stepIdx,
    });
    state.stepIdx += 1;
    return;
  }
  if (await handleReasoningOrSourcePart(opts, part, state)) return;
  if (await handleProviderToolPart(opts, part, state)) return;
  if (
    part.type === "text-delta" &&
    part.text !== undefined &&
    part.text !== ""
  ) {
    await closePendingProviderTools(opts, state);
    const delta = state.needsStepBreak ? `\n\n${part.text}` : part.text;
    state.hasEmittedText = true;
    state.needsStepBreak = false;
    await emitExtractedChunks(
      store,
      sessionId,
      run,
      opts.getExtractor().push(delta),
    );
  }
}

export async function consumeAssistantStream(
  options: StreamConsumeOptions & {
    readonly stream: AsyncIterable<MinimalStreamPart>;
  },
): Promise<void> {
  const state: StreamPartState = {
    lastMessageId: options.run.messageId,
    stepIdx: 0,
    hasEmittedText: false,
    needsStepBreak: false,
    seenSources: new Set(),
    emittedReasoningIds: new Set(),
    providerTools: new Map(),
  };
  for await (const part of options.stream) {
    await handleAssistantStreamPart(options, part, state);
  }
  await closePendingProviderTools(options, state);
}
