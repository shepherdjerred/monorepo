import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type {
  AttachmentInput,
  SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import {
  attachment,
  markdown,
  text,
  type ContentInput,
  type Message,
  type Space,
} from "@spectrum-ts/core";
import type { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import {
  formatApprovalPingForImessage,
  formatAssistantMessageForImessage,
  MAX_PHOTON_INBOUND_MEDIA_BYTES,
  type InboundPhotonMedia,
} from "#src/channels/photon/photon-format.ts";
import { updateTopicMetaOnSend } from "#src/server/router-helpers.ts";
import { buildUserMessageParts } from "#src/store/message-parts.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type PhotonReplySpace = Pick<
  Space,
  "id" | "startTyping" | "stopTyping"
> & {
  readonly type?: string;
  readonly phone?: string;
  readonly send: (content: ContentInput) => Promise<unknown>;
};

export type PhotonInboundMessage = Pick<
  Message,
  "id" | "direction" | "timestamp" | "content" | "sender"
> & {
  readonly read: () => Promise<void>;
  readonly react: (
    emoji: string,
  ) => Promise<{ readonly unsend: () => Promise<void> } | undefined>;
};

async function swallow<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch {
    return;
  }
}

export async function sendPhotonSafeMarkdown(
  space: PhotonReplySpace,
  body: string,
): Promise<void> {
  const trimmed = body.trim();
  if (trimmed === "") return;
  try {
    await space.send(markdown(trimmed));
  } catch {
    await space.send(text(trimmed));
  }
}

export async function ingestInboundPhotonMedia(options: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly media: readonly InboundPhotonMedia[];
}): Promise<readonly AttachmentInput[]> {
  const uploaded: AttachmentInput[] = [];
  for (const item of options.media) {
    if (item.size !== undefined && item.size > MAX_PHOTON_INBOUND_MEDIA_BYTES) {
      continue;
    }
    try {
      const buf = await item.read();
      if (
        buf.byteLength === 0 ||
        buf.byteLength > MAX_PHOTON_INBOUND_MEDIA_BYTES
      ) {
        continue;
      }
      const saved = await options.store.writeAttachment(
        options.sessionId,
        item.name,
        new Uint8Array(buf),
      );
      uploaded.push({
        blobRef: saved.blobRef,
        name: item.name,
        mediaType: item.mimeType,
        sizeBytes: saved.sizeBytes,
      });
    } catch {
      // Skip unreadable attachment without dropping the user's message.
    }
  }
  return uploaded;
}

async function deliverAssistantMessageToPhoton(options: {
  readonly space: PhotonReplySpace;
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly messageId: string;
  readonly irisPublicUrl: string;
}): Promise<void> {
  const { messages } = await options.store.loadSessionState(options.sessionId);
  const msg = messages.find((item) => item.id === options.messageId);
  if (msg === undefined) return;
  const formatted = formatAssistantMessageForImessage(
    msg,
    options.irisPublicUrl,
  );
  if (formatted.chunks.length === 0 && formatted.attachments.length === 0) {
    await sendPhotonSafeMarkdown(options.space, "(Done.)");
    return;
  }
  for (const chunk of formatted.chunks) {
    await sendPhotonSafeMarkdown(options.space, chunk);
  }
  for (const filePart of formatted.attachments) {
    try {
      const absPath = options.store.resolveAttachmentPath(
        options.sessionId,
        filePart.blobRef,
      );
      await options.space.send(
        attachment(absPath, {
          name: filePart.name,
          mimeType: filePart.mediaType,
        }),
      );
    } catch {
      // Ignore individual outbound attachment upload failure.
    }
  }
}

async function sendLogged(
  space: PhotonReplySpace,
  body: string,
  onErrorLog: (error: unknown) => void,
): Promise<void> {
  try {
    await sendPhotonSafeMarkdown(space, body);
  } catch (error) {
    onErrorLog(error);
  }
}

function resolveFollowUpStreamId(
  evt: StreamEvent,
  targetStreamId: string | null,
): string | null {
  return evt.type === "run_started" &&
    evt.streamId !== undefined &&
    evt.streamId !== targetStreamId
    ? evt.streamId
    : null;
}

type RunPhotonTurnOptions = {
  readonly space: PhotonReplySpace;
  readonly message: PhotonInboundMessage;
  readonly sessionId: string;
  readonly promptText: string;
  readonly attachments: readonly AttachmentInput[];
  readonly irisPublicUrl: string;
  readonly store: FileSqliteSessionStore;
  readonly runner: FreeHandGatewayRunner;
  readonly onErrorLog: (error: unknown) => void;
};

async function appendInboundPhotonUserMessage(
  options: RunPhotonTurnOptions,
  meta: SessionMeta,
): Promise<{ readonly userMsgId: string; readonly nextMeta: SessionMeta }> {
  const { store, sessionId } = options;
  const { messages } = await store.loadSessionState(sessionId);
  const now = new Date().toISOString();
  const userMsgId = `msg-${crypto.randomUUID().slice(0, 10)}`;
  const parts = await buildUserMessageParts({
    store,
    sessionId,
    userMsgId,
    text: options.promptText,
    attachments: options.attachments,
  });
  const seq = store.nextSeq(sessionId);
  const userMessage: IrisMessage = {
    id: userMsgId,
    localKey: `photon-${options.message.id}`,
    clientTempId: `photon-${options.message.id}`,
    sessionId,
    parentMessageId: messages.at(-1)?.id ?? null,
    role: "user",
    source: "imessage",
    status: "complete",
    createdAt: now,
    updatedAt: now,
    seq,
    parts,
  };
  await store.appendEvent({
    seq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId,
    timestamp: now,
    type: "message_created",
    message: userMessage,
  });
  const nextMeta = await updateTopicMetaOnSend({
    store,
    meta,
    text: options.promptText,
    attachments: options.attachments,
    now,
    sentSeq: seq,
    source: "imessage",
  });
  return { userMsgId, nextMeta };
}

export async function runPhotonSessionTurn(
  options: RunPhotonTurnOptions,
): Promise<void> {
  const { space, message, sessionId, store, runner } = options;
  const meta = store.getSession(sessionId);
  if (meta === null) {
    await sendPhotonSafeMarkdown(space, "Active session was not found.");
    return;
  }

  const activeRun = runner.getActiveRunInfo(sessionId);
  if (activeRun !== null) {
    await runner.enqueueSteer(sessionId, {
      id: `photon-${message.id}`,
      text: options.promptText,
      attachments: options.attachments,
      clientTempId: `photon-${message.id}`,
      source: "imessage",
    });
    await swallow(() => message.react("👀"));
    return;
  }

  const eyeReaction = await swallow(() => message.react("👀"));
  await swallow(() => space.startTyping());

  const needsAutoTitle = meta.kind === "topic" && meta.title === "New Chat";
  const { userMsgId, nextMeta } = await appendInboundPhotonUserMessage(
    options,
    meta,
  );

  const turnState: {
    finished: boolean;
    draining: boolean;
    targetStreamId: string | null;
    awaitingFollowUp: boolean;
  } = {
    finished: false,
    draining: false,
    targetStreamId: null,
    awaitingFollowUp: false,
  };
  const sentApprovals = new Set<string>();
  const deliveredMessages = new Set<string>();
  const queue: StreamEvent[] = [];
  let resolveDone: (() => void) | null = null;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const finishTurn = async (): Promise<void> => {
    turnState.finished = true;
    unsubscribe();
    await swallow(() => space.stopTyping());
    if (eyeReaction !== undefined) await swallow(() => eyeReaction.unsend());
    resolveDone?.();
  };

  const deliverOnce = async (messageId: string): Promise<void> => {
    if (deliveredMessages.has(messageId)) return;
    deliveredMessages.add(messageId);
    try {
      await deliverAssistantMessageToPhoton({
        space,
        store,
        sessionId,
        messageId,
        irisPublicUrl: options.irisPublicUrl,
      });
    } catch (error) {
      options.onErrorLog(error);
    }
  };

  const handleOneEvent = async (evt: StreamEvent): Promise<void> => {
    if (turnState.finished) return;
    if (evt.type === "approval_requested") {
      if (sentApprovals.has(evt.approvalId)) return;
      sentApprovals.add(evt.approvalId);
      const ping = formatApprovalPingForImessage(evt, options.irisPublicUrl);
      await sendLogged(space, ping, options.onErrorLog);
      return;
    }
    if (turnState.awaitingFollowUp) {
      const nextStreamId = resolveFollowUpStreamId(
        evt,
        turnState.targetStreamId,
      );
      if (nextStreamId !== null) {
        turnState.targetStreamId = nextStreamId;
        turnState.awaitingFollowUp = false;
        return;
      }
    }
    if (
      turnState.targetStreamId === null ||
      (evt.streamId !== undefined && evt.streamId !== turnState.targetStreamId)
    ) {
      return;
    }
    if (evt.type === "run_completed") {
      await deliverOnce(evt.messageId);
      if (evt.followUpPending === true) {
        turnState.awaitingFollowUp = true;
      } else {
        await finishTurn();
      }
      return;
    }
    if (evt.type === "run_aborted") {
      await sendLogged(space, "Stopped.", options.onErrorLog);
      await finishTurn();
      return;
    }
    if (evt.type === "run_error") {
      await sendLogged(
        space,
        `Error: ${evt.errorText.slice(0, 200)}`,
        options.onErrorLog,
      );
      await finishTurn();
    }
  };

  const drainQueue = async (): Promise<void> => {
    if (turnState.draining) return;
    turnState.draining = true;
    try {
      while (!turnState.finished && queue.length > 0) {
        const next = queue.shift();
        if (next !== undefined) await handleOneEvent(next);
      }
    } finally {
      turnState.draining = false;
    }
  };

  const unsubscribe = store.subscribe(sessionId, (evt) => {
    queue.push(evt);
    if (
      evt.type === "approval_requested" ||
      turnState.targetStreamId !== null
    ) {
      void drainQueue();
    }
  });

  try {
    const run = await runner.startAssistantTurn({
      session: nextMeta,
      parentUserMessageId: userMsgId,
      modelId: nextMeta.modelId,
    });
    turnState.targetStreamId = run.streamId;
    if (needsAutoTitle) {
      runner.scheduleAutoTitle({
        sessionId: nextMeta.id,
        placeholderTitle: nextMeta.title,
        userText: options.promptText,
        attachments: options.attachments,
      });
    }
    void drainQueue();
    await donePromise;
  } catch (error) {
    options.onErrorLog(error);
    await finishTurn();
  }
}
