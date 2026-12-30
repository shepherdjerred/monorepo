import type { StreamEvent } from "#src/events.ts";
import type {
  PendingQuestion,
  ResearchWorkerState,
  SessionPlan,
} from "#src/interactive.ts";
import type { IrisMessage, MessagePart, ToolPart } from "#src/messages.ts";

export type QueuedSteerItem = {
  readonly id: string;
  readonly text: string;
};

export type SessionStreamState = {
  readonly messages: readonly IrisMessage[];
  readonly highestSeq: number;
  readonly activeStreamId: string | null;
  readonly activeMessageId: string | null;
  readonly liveToolOutput: Readonly<Record<string, string>>;
  readonly queuedSteers: readonly QueuedSteerItem[];
  readonly pendingQuestion: PendingQuestion | null;
  readonly plan: SessionPlan | null;
  readonly researchWorkers: readonly ResearchWorkerState[];
};

export function updateMessage(
  messages: readonly IrisMessage[],
  messageId: string,
  updater: (msg: IrisMessage) => IrisMessage,
): readonly IrisMessage[] {
  const idx = messages.findIndex((msg) => msg.id === messageId);
  if (idx === -1) return messages;
  const current = messages[idx];
  if (current === undefined) return messages;
  return [
    ...messages.slice(0, idx),
    updater(current),
    ...messages.slice(idx + 1),
  ];
}

export function upsertPart(
  parts: readonly MessagePart[],
  partId: string,
  updater: (existing: MessagePart | undefined) => MessagePart,
): MessagePart[] {
  const idx = parts.findIndex((part) => part.partId === partId);
  if (idx === -1) {
    return [...parts, updater(undefined)];
  }
  const existing = parts[idx];
  return [...parts.slice(0, idx), updater(existing), ...parts.slice(idx + 1)];
}

export function updateToolPart(
  parts: readonly MessagePart[],
  toolCallId: string,
  updater: (existing: ToolPart) => ToolPart,
): MessagePart[] {
  return parts.map((part) =>
    part.type === "tool" && part.toolCallId === toolCallId
      ? updater(part)
      : part,
  );
}

function omitRecordKey(
  record: Readonly<Record<string, string>>,
  keyToOmit: string,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== keyToOmit) {
      next[key] = value;
    }
  }
  return next;
}

export function applyToolEvents(
  state: SessionStreamState,
  event: Extract<
    StreamEvent,
    {
      type:
        | "tool_input_delta"
        | "tool_call"
        | "tool_live_chunk"
        | "tool_result";
    }
  >,
): SessionStreamState {
  if (event.type === "tool_live_chunk") {
    const prev = state.liveToolOutput[event.toolCallId] ?? "";
    const combined = prev + event.chunk;
    const capped =
      combined.length > 32_768 ? combined.slice(-32_768) : combined;
    return {
      ...state,
      liveToolOutput: {
        ...state.liveToolOutput,
        [event.toolCallId]: capped,
      },
    };
  }

  if (event.type === "tool_input_delta") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: upsertPart(msg.parts, event.partId, (existing) => {
        const prevRaw =
          existing?.type === "tool" ? (existing.rawInput ?? "") : "";
        return {
          type: "tool",
          partId: event.partId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          state: "input_streaming",
          rawInput: prevRaw + event.rawDelta,
          inputEncoding: event.inputEncoding,
          truncatedBytes: 0,
        };
      }),
    }));
    return { ...state, messages };
  }

  if (event.type === "tool_call") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: upsertPart(msg.parts, event.partId, (existing) => {
        const prevRaw =
          existing?.type === "tool" ? existing.rawInput : undefined;
        return {
          type: "tool",
          partId: event.partId,
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          ...(event.summary === undefined ? {} : { summary: event.summary }),
          state: "input_available",
          input: event.input,
          ...(prevRaw === undefined ? {} : { rawInput: prevRaw }),
          truncatedBytes: 0,
        };
      }),
    }));
    return { ...state, messages };
  }

  const nextLive = omitRecordKey(state.liveToolOutput, event.toolCallId);
  const messages = updateMessage(state.messages, event.messageId, (msg) => ({
    ...msg,
    updatedAt: event.timestamp,
    parts: updateToolPart(msg.parts, event.toolCallId, (tool) => ({
      ...tool,
      state: event.state,
      ...(event.preview === undefined ? {} : { preview: event.preview }),
      ...(event.outputBlobRef === undefined
        ? {}
        : { outputBlobRef: event.outputBlobRef }),
      truncatedBytes: event.truncatedBytes,
      ...(event.exitCode === undefined ? {} : { exitCode: event.exitCode }),
      ...(event.uiErrorText === undefined
        ? {}
        : { uiErrorText: event.uiErrorText }),
      ...(event.modelErrorText === undefined
        ? {}
        : { modelErrorText: event.modelErrorText }),
      ...(event.durationMs === undefined
        ? {}
        : { durationMs: event.durationMs }),
    })),
  }));
  return { ...state, messages, liveToolOutput: nextLive };
}

export function applyUiEvents(
  state: SessionStreamState,
  event: Extract<StreamEvent, { type: "ui_widget_patch" | "ui_state_patch" }>,
): SessionStreamState {
  if (event.type === "ui_widget_patch") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: upsertPart(msg.parts, event.partId, (existing) => {
        const prevState =
          existing?.type === "ui_widget" ? existing.persistedState : undefined;
        return {
          type: "ui_widget",
          partId: event.partId,
          widgetId: event.widgetId,
          revision: event.revision,
          status: event.status,
          sourceCode: event.sourceCode,
          ...(event.compiledCode === undefined
            ? {}
            : { compiledCode: event.compiledCode }),
          ...(prevState === undefined ? {} : { persistedState: prevState }),
          fallbackMarkdown: event.fallbackMarkdown,
          ...(event.errorMessage === undefined
            ? {}
            : { errorMessage: event.errorMessage }),
        };
      }),
    }));
    return { ...state, messages };
  }

  const messages = updateMessage(state.messages, event.messageId, (msg) => ({
    ...msg,
    updatedAt: event.timestamp,
    parts: msg.parts.map((part) => {
      if (part.type === "ui_widget" && part.widgetId === event.widgetId) {
        return {
          ...part,
          persistedState: {
            ...part.persistedState,
            ...event.patch,
          },
        };
      }
      return part;
    }),
  }));
  return { ...state, messages };
}

export function finalizeStreamingParts(
  parts: readonly MessagePart[],
  closeTools: boolean,
): MessagePart[] {
  return parts.map((part) => {
    if (part.type === "text" || part.type === "reasoning") {
      return { ...part, state: "done" };
    }
    if (
      closeTools &&
      part.type === "tool" &&
      (part.state === "input_streaming" || part.state === "input_available")
    ) {
      return { ...part, state: "output_available" };
    }
    return part;
  });
}

export function applySteerEvents(
  state: SessionStreamState,
  event: Extract<
    StreamEvent,
    { type: "steer_queued" | "steer_cancelled" | "turn_steered" }
  >,
  reconcile: (
    messages: readonly IrisMessage[],
    incoming: IrisMessage,
  ) => readonly IrisMessage[],
): SessionStreamState {
  if (event.type === "steer_queued") {
    if (state.queuedSteers.some((item) => item.id === event.steerId)) {
      return state;
    }
    return {
      ...state,
      queuedSteers: [
        ...state.queuedSteers,
        { id: event.steerId, text: event.text },
      ],
    };
  }
  if (event.type === "steer_cancelled") {
    return {
      ...state,
      queuedSteers: state.queuedSteers.filter(
        (item) => item.id !== event.steerId,
      ),
    };
  }
  const finalized = updateMessage(
    state.messages,
    event.previousAssistantMessageId,
    (msg) => ({
      ...msg,
      status: "complete",
      updatedAt: event.timestamp,
      parts: finalizeStreamingParts(msg.parts, true),
    }),
  );
  const withUser = reconcile(finalized, event.userMessage);
  const withNext = reconcile(withUser, event.nextAssistantMessage);
  return {
    ...state,
    messages: withNext,
    activeMessageId: event.nextAssistantMessage.id,
    queuedSteers: [],
  };
}

export function applyInteractiveEvents(
  state: SessionStreamState,
  event: Extract<
    StreamEvent,
    {
      type:
        | "question_requested"
        | "question_answered"
        | "plan_updated"
        | "plan_responded"
        | "research_worker_updated";
    }
  >,
): SessionStreamState {
  if (event.type === "question_requested") {
    return { ...state, pendingQuestion: event.question };
  }
  if (event.type === "question_answered") {
    if (state.pendingQuestion?.id !== event.questionId) return state;
    return { ...state, pendingQuestion: null };
  }
  if (event.type === "plan_updated") {
    return { ...state, plan: event.plan };
  }
  if (event.type === "research_worker_updated") {
    const idx = state.researchWorkers.findIndex(
      (item) => item.id === event.worker.id,
    );
    const nextWorkers =
      idx === -1
        ? [...state.researchWorkers, event.worker]
        : [
            ...state.researchWorkers.slice(0, idx),
            event.worker,
            ...state.researchWorkers.slice(idx + 1),
          ];
    return { ...state, researchWorkers: nextWorkers };
  }
  if (state.plan?.id !== event.planId) return state;
  return {
    ...state,
    plan: {
      ...state.plan,
      status: event.action === "approve" ? "approved" : "cancelled",
      updatedAt: event.timestamp,
    },
  };
}
