import { readFile } from "node:fs/promises";
import type {
  IrisMessage,
  MessageMetadata,
  MessagePart,
} from "@shepherdjerred/iris-protocol/messages";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { requireSession } from "#src/server/router-helpers.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export const ForkTopicInputSchema = z.object({
  sourceSessionId: z.string().min(1),
  upToMessageId: z.string().min(1),
  title: z.string().trim().min(1).max(120).optional(),
});

export type ForkTopicInput = z.infer<typeof ForkTopicInputSchema>;

function collectAncestorChain(
  messages: readonly IrisMessage[],
  upToMessageId: string,
): { readonly targetMsg: IrisMessage; readonly chain: readonly IrisMessage[] } {
  const byId = new Map<string, IrisMessage>();
  for (const msg of messages) {
    byId.set(msg.id, msg);
  }
  const targetMsg = byId.get(upToMessageId);
  if (targetMsg === undefined) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Message not found" });
  }

  const reversed: IrisMessage[] = [];
  const visited = new Set<string>();
  let cursor: IrisMessage | undefined = targetMsg;
  while (cursor !== undefined && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (cursor.role !== "system") {
      reversed.push(cursor);
    }
    cursor =
      cursor.parentMessageId === null
        ? undefined
        : byId.get(cursor.parentMessageId);
  }
  return { targetMsg, chain: reversed.reverse() };
}

function extractFirstTextLine(msg: IrisMessage | undefined): string | null {
  if (msg === undefined || msg.role === "system") return null;
  for (const part of msg.parts) {
    if (part.type !== "text") continue;
    for (const rawLine of part.text.split(/\r?\n/u)) {
      const cleaned = rawLine.replaceAll(/\s+/gu, " ").trim();
      if (cleaned !== "") {
        return cleaned.slice(0, 60).trim();
      }
    }
  }
  return null;
}

function cloneMetadataWithoutPromotion(
  metadata: MessageMetadata | undefined,
): MessageMetadata | undefined {
  if (metadata === undefined) return undefined;
  const copy: MessageMetadata = { ...metadata };
  delete copy.promotedToSessionId;
  delete copy.promotedToTitle;
  return Object.keys(copy).length === 0 ? undefined : copy;
}

async function cloneForkParts(options: {
  readonly store: FileSqliteSessionStore;
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly parts: readonly MessagePart[];
}): Promise<MessagePart[]> {
  const cloned: MessagePart[] = [];
  for (const part of options.parts) {
    if (part.type !== "file") {
      cloned.push(part);
      continue;
    }
    try {
      const srcPath = options.store.resolveAttachmentPath(
        options.sourceSessionId,
        part.blobRef,
      );
      const raw = await readFile(srcPath);
      const written = await options.store.writeAttachment(
        options.targetSessionId,
        part.name,
        new Uint8Array(raw),
      );
      cloned.push({
        ...part,
        blobRef: written.blobRef,
        sizeBytes: written.sizeBytes,
      });
    } catch {
      // Gracefully skip attachment parts whose blob is missing on disk.
    }
  }
  return cloned;
}

export async function forkTopicFromMessage(
  store: FileSqliteSessionStore,
  input: ForkTopicInput,
): Promise<SessionMeta> {
  const sourceMeta = requireSession(store, input.sourceSessionId);
  const { messages } = await store.loadSessionState(input.sourceSessionId);
  const { targetMsg, chain } = collectAncestorChain(
    messages,
    input.upToMessageId,
  );

  const title =
    input.title ??
    extractFirstTextLine(targetMsg) ??
    extractFirstTextLine(chain.find((msg) => msg.role === "user")) ??
    "Branched Chat";

  const created = await store.createTopic({
    title,
    modelId: sourceMeta.modelId,
    modelTier: sourceMeta.modelTier,
    ephemeral: false,
  });
  const newTopic: SessionMeta = {
    ...created,
    reasoningEffort: sourceMeta.reasoningEffort,
    webSearchEnabled: sourceMeta.webSearchEnabled,
  };
  await store.saveSessionMeta(newTopic);

  const now = new Date().toISOString();
  let parentId: string | null = null;
  for (const sourceMsg of chain) {
    const newId = `msg-${crypto.randomUUID().slice(0, 10)}`;
    const seq = store.nextSeq(newTopic.id);
    const parts = await cloneForkParts({
      store,
      sourceSessionId: sourceMeta.id,
      targetSessionId: newTopic.id,
      parts: sourceMsg.parts,
    });
    const metadata = cloneMetadataWithoutPromotion(sourceMsg.metadata);
    const clonedMessage: IrisMessage = {
      id: newId,
      localKey: newId,
      sessionId: newTopic.id,
      parentMessageId: parentId,
      role: sourceMsg.role,
      source: sourceMsg.source,
      status: "complete",
      createdAt: sourceMsg.createdAt,
      updatedAt: sourceMsg.updatedAt,
      seq,
      parts,
      ...(metadata === undefined ? {} : { metadata }),
    };
    await store.appendEvent({
      seq,
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: newTopic.id,
      timestamp: now,
      type: "message_created",
      message: clonedMessage,
    });
    parentId = newId;
  }

  await store.appendEvent({
    seq: store.nextSeq(sourceMeta.id),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: sourceMeta.id,
    timestamp: now,
    type: "message_metadata",
    messageId: input.upToMessageId,
    metadata: {
      promotedToSessionId: newTopic.id,
      promotedToTitle: newTopic.title,
    },
  });

  return store.getSession(newTopic.id) ?? newTopic;
}
