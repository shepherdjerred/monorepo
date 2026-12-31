import type { StreamEvent } from "#src/events.ts";
import type { IrisMessage } from "#src/messages.ts";
import {
  applyInteractiveEvents,
  applySteerEvents,
  applyToolEvents,
  applyUiEvents,
  finalizeStreamingParts,
  type SessionStreamState,
  updateMessage,
  updateToolPart,
  upsertPart,
} from "#src/reducer-parts.ts";

export function createInitialSessionStreamState(
  messages: readonly IrisMessage[] = [],
  highestSeq = 0,
): SessionStreamState {
  return {
    messages,
    highestSeq,
    activeStreamId: null,
    activeMessageId: null,
    liveToolOutput: {},
    queuedSteers: [],
    pendingQuestion: null,
    plan: null,
    researchWorkers: [],
  };
}

function sortMessages(
  messages: readonly IrisMessage[],
): readonly IrisMessage[] {
  return [...messages].sort((left, right) => {
    if (left.seq !== null && right.seq !== null) {
      return left.seq - right.seq;
    }
    if (left.seq !== null) return -1;
    if (right.seq !== null) return 1;
    return left.createdAt.localeCompare(right.createdAt);
  });
}

/**
 * Pure, idempotent reconciliation for POST vs SSE races.
 * Preserves `localKey` when replacing an optimistic `clientTempId` row so
 * virtualizer keys and open tool disclosures never reset.
 */
export function reconcileMessage(
  messages: readonly IrisMessage[],
  incoming: IrisMessage,
): readonly IrisMessage[] {
  const byIdIndex = messages.findIndex((item) => item.id === incoming.id);
  if (byIdIndex !== -1) {
    const existing = messages[byIdIndex];
    if (existing === undefined) return messages;
    const merged: IrisMessage = {
      ...existing,
      ...incoming,
      localKey: existing.localKey,
    };
    return [
      ...messages.slice(0, byIdIndex),
      merged,
      ...messages.slice(byIdIndex + 1),
    ];
  }

  if (incoming.clientTempId !== undefined) {
    const byTempIndex = messages.findIndex(
      (item) => item.clientTempId === incoming.clientTempId,
    );
    if (byTempIndex !== -1) {
      const existing = messages[byTempIndex];
      if (existing === undefined) return messages;
      const merged: IrisMessage = {
        ...incoming,
        localKey: existing.localKey,
      };
      return sortMessages([
        ...messages.slice(0, byTempIndex),
        merged,
        ...messages.slice(byTempIndex + 1),
      ]);
    }
  }

  return sortMessages([...messages, incoming]);
}

function applyTextLikeEvent(
  state: SessionStreamState,
  event: Extract<StreamEvent, { type: "text_delta" | "reasoning_delta" }>,
): SessionStreamState {
  const kind = event.type === "text_delta" ? "text" : "reasoning";
  const messages = updateMessage(state.messages, event.messageId, (msg) => ({
    ...msg,
    status: msg.status === "complete" ? "complete" : "streaming",
    updatedAt: event.timestamp,
    parts: upsertPart(msg.parts, event.partId, (existing) => {
      const prevText = existing?.type === kind ? existing.text : "";
      return {
        type: kind,
        partId: event.partId,
        text: prevText + event.delta,
        state: event.done ? "done" : "streaming",
      };
    }),
  }));
  return { ...state, messages };
}

function applyTerminalOrMetaEvent(
  state: SessionStreamState,
  event: Extract<
    StreamEvent,
    {
      type:
        | "message_metadata"
        | "run_completed"
        | "run_aborted"
        | "run_error"
        | "approval_requested"
        | "approval_resolved";
    }
  >,
): SessionStreamState {
  if (event.type === "message_metadata") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      metadata: { ...msg.metadata, ...event.metadata },
    }));
    return { ...state, messages };
  }

  if (
    event.type === "approval_requested" ||
    event.type === "approval_resolved"
  ) {
    if (event.messageId === undefined || event.toolCallId === undefined) {
      return state;
    }
    const targetCallId = event.toolCallId;
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: updateToolPart(msg.parts, targetCallId, (tool) => ({
        ...tool,
        approvalId: event.approvalId,
        ...(event.type === "approval_requested" &&
        event.externalApprovalUrl !== undefined
          ? { externalApprovalUrl: event.externalApprovalUrl }
          : {}),
        state:
          event.type === "approval_requested"
            ? "approval_requested"
            : event.decision === "deny" || event.decision === "expired"
              ? "output_denied"
              : "approval_responded",
      })),
    }));
    return { ...state, messages };
  }

  const nextStatus =
    event.type === "run_completed"
      ? "complete"
      : event.type === "run_aborted"
        ? "aborted"
        : "error";

  const messages = updateMessage(state.messages, event.messageId, (msg) => ({
    ...msg,
    status: nextStatus,
    updatedAt: event.timestamp,
    parts: finalizeStreamingParts(msg.parts, event.type === "run_completed"),
    ...(event.type === "run_completed" && event.metadata !== undefined
      ? { metadata: { ...msg.metadata, ...event.metadata } }
      : {}),
    ...(event.type === "run_error" ? { errorText: event.errorText } : {}),
  }));

  const keepActiveForFollowUp =
    event.type === "run_completed" && event.followUpPending === true;

  return {
    ...state,
    messages,
    activeStreamId: keepActiveForFollowUp ? state.activeStreamId : null,
    activeMessageId: keepActiveForFollowUp ? state.activeMessageId : null,
    queuedSteers: keepActiveForFollowUp ? state.queuedSteers : [],
    pendingQuestion: null,
  };
}

function applyLifecycleEvent(
  state: SessionStreamState,
  event: Extract<
    StreamEvent,
    {
      type:
        | "message_created"
        | "run_started"
        | "step_start"
        | "step_finish"
        | "step_reset"
        | "resync_required";
    }
  >,
): SessionStreamState {
  if (event.type === "message_created") {
    return {
      ...state,
      messages: reconcileMessage(state.messages, event.message),
    };
  }
  if (event.type === "run_started") {
    return {
      ...state,
      activeStreamId: event.streamId ?? state.activeStreamId,
      activeMessageId: event.messageId,
      queuedSteers: [],
      researchWorkers: [],
    };
  }
  if (event.type === "step_start") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: [
        ...msg.parts,
        {
          type: "step_start",
          partId: event.partId,
          stepIndex: event.stepIndex,
        },
      ],
    }));
    return { ...state, messages };
  }
  if (event.type === "step_reset") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => {
      const stepIdx = msg.parts.findLastIndex(
        (part) =>
          part.type === "step_start" && part.stepIndex === event.stepIndex,
      );
      if (stepIdx === -1) return msg;
      return {
        ...msg,
        updatedAt: event.timestamp,
        parts: msg.parts.slice(0, stepIdx + 1),
      };
    });
    return { ...state, messages };
  }
  return state;
}

function dispatchAuxiliaryEvent(
  state: SessionStreamState,
  event: StreamEvent,
): SessionStreamState | undefined {
  if (
    event.type === "steer_queued" ||
    event.type === "steer_cancelled" ||
    event.type === "turn_steered"
  ) {
    return applySteerEvents(state, event, reconcileMessage);
  }
  if (
    event.type === "tool_input_delta" ||
    event.type === "tool_call" ||
    event.type === "tool_live_chunk" ||
    event.type === "tool_result"
  ) {
    return applyToolEvents(state, event);
  }
  if (
    event.type === "question_requested" ||
    event.type === "question_answered" ||
    event.type === "plan_updated" ||
    event.type === "plan_responded" ||
    event.type === "research_worker_updated"
  ) {
    return applyInteractiveEvents(state, event);
  }
  return undefined;
}

function dispatchNonMetaEvent(
  state: SessionStreamState,
  event: StreamEvent,
): SessionStreamState | undefined {
  if (event.type === "text_delta" || event.type === "reasoning_delta") {
    return applyTextLikeEvent(state, event);
  }
  if (event.type === "file_attached") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: upsertPart(msg.parts, event.partId, () => ({
        type: "file",
        partId: event.partId,
        name: event.name,
        mediaType: event.mediaType,
        blobRef: event.blobRef,
        sizeBytes: event.sizeBytes,
        ...(event.caption === undefined ? {} : { caption: event.caption }),
      })),
    }));
    return { ...state, messages };
  }
  if (event.type === "source_url") {
    const messages = updateMessage(state.messages, event.messageId, (msg) => ({
      ...msg,
      updatedAt: event.timestamp,
      parts: upsertPart(msg.parts, event.partId, () => ({
        type: "source_url",
        partId: event.partId,
        url: event.url,
        ...(event.title === undefined ? {} : { title: event.title }),
      })),
    }));
    return { ...state, messages };
  }
  if (event.type === "ui_widget_patch" || event.type === "ui_state_patch") {
    return applyUiEvents(state, event);
  }
  return dispatchAuxiliaryEvent(state, event);
}

function dispatchStreamEvent(
  state: SessionStreamState,
  event: StreamEvent,
): SessionStreamState {
  const handled = dispatchNonMetaEvent(state, event);
  if (handled !== undefined) return handled;
  if (
    event.type === "message_created" ||
    event.type === "run_started" ||
    event.type === "step_start" ||
    event.type === "step_finish" ||
    event.type === "step_reset" ||
    event.type === "resync_required"
  ) {
    return applyLifecycleEvent(state, event);
  }
  if (
    event.type === "message_metadata" ||
    event.type === "approval_requested" ||
    event.type === "approval_resolved" ||
    event.type === "run_completed" ||
    event.type === "run_aborted" ||
    event.type === "run_error"
  ) {
    return applyTerminalOrMetaEvent(state, event);
  }
  return state;
}

export function isTransientEvent(event: StreamEvent): boolean {
  return (
    event.type === "tool_live_chunk" ||
    event.type === "steer_queued" ||
    event.type === "steer_cancelled"
  );
}

export function applyStreamEvent(
  state: SessionStreamState,
  event: StreamEvent,
): SessionStreamState {
  const transient = isTransientEvent(event);
  if (!transient && event.seq <= state.highestSeq) {
    return state;
  }

  const nextState: SessionStreamState = {
    ...state,
    highestSeq: transient
      ? state.highestSeq
      : Math.max(state.highestSeq, event.seq),
  };

  return dispatchStreamEvent(nextState, event);
}
