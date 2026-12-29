import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import type { ModelMessage } from "ai";
import {
  entriesToModelMessages,
  irisMessageToContextEntry,
} from "#src/brain/context-format.ts";
import type { QueuedSteerEntry, RunHandle } from "#src/brain/runner-helpers.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { buildUserMessageParts } from "#src/store/message-parts.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

function buildTransientSteerEnvelope(
  store: FileSqliteSessionStore,
  sessionId: string,
  streamId: string,
) {
  return {
    seq: Math.max(1, store.getSession(sessionId)?.lastSeq ?? 1),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId,
    streamId,
    timestamp: new Date().toISOString(),
    transient: true as const,
  };
}

export async function enqueueRunSteer(
  store: FileSqliteSessionStore,
  sessionId: string,
  active: RunHandle | undefined,
  entry: QueuedSteerEntry,
): Promise<boolean> {
  if (active === undefined || active.controller.signal.aborted) return false;
  active.steeringQueue.push(entry);
  await store.appendEvent({
    ...buildTransientSteerEnvelope(store, sessionId, active.streamId),
    type: "steer_queued",
    steerId: entry.id,
    text: entry.text,
  });
  return true;
}

export async function cancelRunSteer(
  store: FileSqliteSessionStore,
  sessionId: string,
  active: RunHandle | undefined,
  steerId: string,
): Promise<boolean> {
  if (active === undefined) return false;
  const idx = active.steeringQueue.findIndex((item) => item.id === steerId);
  if (idx === -1) return false;
  active.steeringQueue.splice(idx, 1);
  await store.appendEvent({
    ...buildTransientSteerEnvelope(store, sessionId, active.streamId),
    type: "steer_cancelled",
    steerId,
  });
  return true;
}

export async function splitTurnForSteers(input: {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly sessionDir: string;
  readonly modelId: string;
  readonly run: RunHandle;
  readonly steers: readonly QueuedSteerEntry[];
  readonly onBeforeSplit: () => Promise<void>;
  readonly onAfterSplit: () => void;
}): Promise<ModelMessage> {
  await input.onBeforeSplit();
  const prevAssistantId = input.run.messageId;
  const combinedText = input.steers
    .map((item) => item.text.trim())
    .filter((t) => t !== "")
    .join("\n\n");
  const allAttachments = input.steers.flatMap((item) => item.attachments);
  const firstSteer = input.steers[0];
  const now = new Date().toISOString();
  const userMsgId = `msg-${crypto.randomUUID().slice(0, 10)}`;
  const nextAssistantId = `msg-${crypto.randomUUID().slice(0, 10)}`;

  const userParts = await buildUserMessageParts({
    store: input.store,
    sessionId: input.sessionId,
    userMsgId,
    text: combinedText,
    attachments: allAttachments,
  });

  const userSeq = input.store.nextSeq(input.sessionId);
  const nextSeq = input.store.nextSeq(input.sessionId);

  const userMessage: IrisMessage = {
    id: userMsgId,
    localKey: firstSteer?.clientTempId ?? userMsgId,
    ...(firstSteer === undefined
      ? {}
      : { clientTempId: firstSteer.clientTempId }),
    sessionId: input.sessionId,
    parentMessageId: prevAssistantId,
    role: "user",
    source: firstSteer?.source ?? "web",
    status: "complete",
    createdAt: now,
    updatedAt: now,
    seq: userSeq,
    parts: userParts,
  };

  const nextAssistantMessage: IrisMessage = {
    id: nextAssistantId,
    localKey: nextAssistantId,
    sessionId: input.sessionId,
    parentMessageId: userMsgId,
    role: "assistant",
    source: "web",
    status: "streaming",
    createdAt: now,
    updatedAt: now,
    seq: nextSeq,
    parts: [],
    metadata: { modelId: input.modelId },
  };

  await input.store.appendEvent({
    seq: nextSeq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.sessionId,
    streamId: input.run.streamId,
    timestamp: now,
    type: "turn_steered",
    previousAssistantMessageId: prevAssistantId,
    userMessage,
    nextAssistantMessage,
  });

  input.run.producedMessageIds.push(userMsgId, nextAssistantId);
  input.run.messageId = nextAssistantId;
  input.onAfterSplit();

  const ctxEntry = irisMessageToContextEntry(userMessage, input.sessionDir);
  if (ctxEntry !== null) {
    const prefixed = {
      ...ctxEntry,
      text: `[Mid-turn steer from user]: ${ctxEntry.text || "(see attached files)"}`,
    };
    const [converted] = await entriesToModelMessages(
      [prefixed],
      input.config,
      input.sessionDir,
      input.modelId,
    );
    if (converted !== undefined) return converted;
  }
  return {
    role: "user",
    content: `[Mid-turn steer from user]: ${combinedText || "(see attached files)"}`,
  };
}

export async function appendSteerFollowUpMessage(input: {
  readonly store: FileSqliteSessionStore;
  readonly session: SessionMeta;
  readonly parentAssistantId: string;
  readonly steers: readonly QueuedSteerEntry[];
}): Promise<string> {
  const text = input.steers
    .map((s) => s.text.trim())
    .filter((t) => t !== "")
    .join("\n\n");
  const attachments = input.steers.flatMap((s) => s.attachments);
  const first = input.steers[0];
  const now = new Date().toISOString();
  const userMsgId = `msg-${crypto.randomUUID().slice(0, 10)}`;
  const parts = await buildUserMessageParts({
    store: input.store,
    sessionId: input.session.id,
    userMsgId,
    text,
    attachments,
  });
  const seq = input.store.nextSeq(input.session.id);
  await input.store.appendEvent({
    seq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: input.session.id,
    timestamp: now,
    type: "message_created",
    message: {
      id: userMsgId,
      localKey: first?.clientTempId ?? userMsgId,
      ...(first === undefined ? {} : { clientTempId: first.clientTempId }),
      sessionId: input.session.id,
      parentMessageId: input.parentAssistantId,
      role: "user",
      source: first?.source ?? "web",
      status: "complete",
      createdAt: now,
      updatedAt: now,
      seq,
      parts,
    },
  });
  return userMsgId;
}
