import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type {
  IrisMessage,
  MessagePart,
} from "@shepherdjerred/iris-protocol/messages";
import {
  SessionMetaSchema,
  type SessionMeta,
} from "@shepherdjerred/iris-protocol/sessions";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { readChatArchive } from "#src/import/archive-reader.ts";
import type {
  ImportArchiveMode,
  ImportedConversation,
  ImportedMessage,
  ImportFormat,
  ImportSummary,
} from "#src/import/import-types.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";
import { slugifyTitle } from "#src/store/store-files.ts";

function isNonEmptyMessage(msg: ImportedMessage): boolean {
  return (
    msg.text.trim() !== "" ||
    (msg.reasoning !== undefined && msg.reasoning.trim() !== "")
  );
}

function externalDedupKey(source: string, externalId: string): string {
  return `${source}:${externalId}`;
}

function allocateSessionId(usedIds: Set<string>): string {
  for (;;) {
    const candidate = `topic-${crypto.randomUUID().slice(0, 8)}`;
    if (!usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
  }
}

function allocateSlug(
  usedSlugs: Set<string>,
  createdAt: string,
  title: string,
  sessionId: string,
): string {
  const datePrefix = createdAt.slice(0, 10);
  const baseSlug = `${datePrefix}-${slugifyTitle(title)}-${sessionId.slice(-4)}`;
  if (!usedSlugs.has(baseSlug)) {
    usedSlugs.add(baseSlug);
    return baseSlug;
  }
  let suffix = 2;
  while (usedSlugs.has(`${baseSlug}-${String(suffix)}`)) {
    suffix += 1;
  }
  const unique = `${baseSlug}-${String(suffix)}`;
  usedSlugs.add(unique);
  return unique;
}

function buildMessageParts(
  msg: ImportedMessage,
  seq: number,
): readonly MessagePart[] {
  const parts: MessagePart[] = [];
  if (msg.reasoning !== undefined && msg.reasoning.trim() !== "") {
    parts.push({
      type: "reasoning",
      partId: `reasoning-${String(seq)}`,
      text: msg.reasoning,
      state: "done",
    });
  }
  if (msg.text.trim() !== "" || parts.length === 0) {
    parts.push({
      type: "text",
      partId: `text-${String(seq)}`,
      text: msg.text,
      state: "done",
    });
  }
  return parts;
}

function buildSessionEvents(
  sessionId: string,
  messages: readonly ImportedMessage[],
): {
  readonly events: readonly StreamEvent[];
  readonly transcript: string;
} {
  const shortId = sessionId.slice(-8);
  const idMap = new Map<string, string>();
  for (const [idx, msg] of messages.entries()) {
    idMap.set(msg.id, `imp-${shortId}-${String(idx + 1)}`);
  }

  const events: StreamEvent[] = [];
  const transcriptChunks: string[] = [];

  for (const [idx, msg] of messages.entries()) {
    const seq = idx + 1;
    const irisMsgId = idMap.get(msg.id) ?? `imp-${shortId}-${String(seq)}`;
    const parentMessageId =
      msg.parentMessageId === null
        ? null
        : (idMap.get(msg.parentMessageId) ?? null);
    const parts = buildMessageParts(msg, seq);
    const irisMessage: IrisMessage = {
      id: irisMsgId,
      localKey: irisMsgId,
      sessionId,
      parentMessageId,
      role: msg.role,
      source: "import",
      status: "complete",
      createdAt: msg.createdAt,
      updatedAt: msg.createdAt,
      seq,
      parts: [...parts],
      ...(msg.modelId === undefined
        ? {}
        : { metadata: { modelId: msg.modelId } }),
    };

    events.push({
      seq,
      eventId: `evt-imp-${shortId}-${String(seq)}`,
      sessionId,
      timestamp: msg.createdAt,
      type: "message_created",
      message: irisMessage,
    });

    const textOnly = parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n")
      .trim();
    if (textOnly !== "") {
      transcriptChunks.push(
        `\n### ${msg.role} (${msg.createdAt})\n\n${textOnly}\n`,
      );
    }
  }

  return { events, transcript: transcriptChunks.join("") };
}

async function persistImportedConversation(input: {
  readonly store: FileSqliteSessionStore;
  readonly config: IrisDaemonConfig;
  readonly conversation: ImportedConversation;
  readonly messages: readonly ImportedMessage[];
  readonly sessionId: string;
  readonly slug: string;
  readonly archived: boolean;
  readonly importedAt: string;
}): Promise<SessionMeta> {
  const { events, transcript } = buildSessionEvents(
    input.sessionId,
    input.messages,
  );
  const meta = SessionMetaSchema.parse({
    id: input.sessionId,
    kind: "topic",
    title: input.conversation.title,
    slug: input.slug,
    modelId: input.conversation.modelId ?? input.config.defaultDeepModel,
    modelTier: "deep",
    archivedAt: input.archived ? input.importedAt : null,
    externalSource: input.conversation.externalSource,
    externalId: input.conversation.externalId,
    importedAt: input.importedAt,
    createdAt: input.conversation.createdAt,
    updatedAt: input.conversation.updatedAt,
    lastSeq: events.length,
    lastReadSeq: events.length,
    unreadCount: 0,
  });

  const dir = input.store.sessionDir("topic", input.slug);
  await mkdir(dir, { recursive: true });
  const jsonl = `${events.map((evt) => JSON.stringify(evt)).join("\n")}\n`;
  await writeFile(path.join(dir, "events.jsonl"), jsonl, "utf8");
  if (transcript !== "") {
    await writeFile(path.join(dir, "transcript.md"), transcript, "utf8");
  }
  await input.store.saveSessionMeta(meta);
  input.store.search.indexSessionEvents(events);
  return meta;
}

function indexExistingSessions(sessions: readonly SessionMeta[]): {
  readonly seenExternalKeys: Set<string>;
  readonly usedIds: Set<string>;
  readonly usedSlugs: Set<string>;
} {
  const seenExternalKeys = new Set<string>();
  const usedIds = new Set<string>();
  const usedSlugs = new Set<string>();
  for (const session of sessions) {
    usedIds.add(session.id);
    usedSlugs.add(session.slug);
    if (
      session.externalSource !== undefined &&
      session.externalId !== undefined
    ) {
      seenExternalKeys.add(
        externalDedupKey(session.externalSource, session.externalId),
      );
    }
  }
  return { seenExternalKeys, usedIds, usedSlugs };
}

export function resolveImportArchiveMode(input: {
  readonly archivedMode?: ImportArchiveMode;
  readonly archived?: boolean | "preserve";
}): ImportArchiveMode {
  if (input.archivedMode !== undefined) return input.archivedMode;
  if (input.archived === true) return "archive_all";
  if (input.archived === false) return "active_all";
  return "preserve";
}

function resolveConversationArchived(
  mode: ImportArchiveMode,
  conversation: ImportedConversation,
): boolean {
  if (mode === "archive_all") return true;
  if (mode === "active_all") return false;
  return conversation.archived ?? false;
}

export async function importParsedConversations(input: {
  readonly store: FileSqliteSessionStore;
  readonly config: IrisDaemonConfig;
  readonly conversations: readonly ImportedConversation[];
  readonly format: ImportFormat;
  readonly dryRun?: boolean;
  readonly archivedMode?: ImportArchiveMode;
  readonly archived?: boolean | "preserve";
  readonly initialErrors?: readonly string[];
}): Promise<ImportSummary> {
  const dryRun = input.dryRun ?? false;
  const archiveMode = resolveImportArchiveMode(input);
  const { seenExternalKeys, usedIds, usedSlugs } = indexExistingSessions(
    input.store.listSessions(),
  );

  let importedCount = 0;
  let skippedDuplicates = 0;
  let emptySkipped = 0;
  let totalMessages = 0;
  const errors = [...(input.initialErrors ?? [])];
  const now = new Date().toISOString();

  for (const conversation of input.conversations) {
    const messages = conversation.messages.filter((msg) =>
      isNonEmptyMessage(msg),
    );
    if (messages.length === 0) {
      emptySkipped += 1;
      continue;
    }

    const dedupKey = externalDedupKey(
      conversation.externalSource,
      conversation.externalId,
    );
    if (seenExternalKeys.has(dedupKey)) {
      skippedDuplicates += 1;
      continue;
    }
    seenExternalKeys.add(dedupKey);

    if (dryRun) {
      importedCount += 1;
      totalMessages += messages.length;
      continue;
    }

    try {
      const sessionId = allocateSessionId(usedIds);
      const slug = allocateSlug(
        usedSlugs,
        conversation.createdAt,
        conversation.title,
        sessionId,
      );
      await persistImportedConversation({
        store: input.store,
        config: input.config,
        conversation,
        messages,
        sessionId,
        slug,
        archived: resolveConversationArchived(archiveMode, conversation),
        importedAt: now,
      });
      importedCount += 1;
      totalMessages += messages.length;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      errors.push(
        `Failed to import ${conversation.externalSource}:${conversation.externalId}: ${detail}`,
      );
    }
  }

  return {
    format: input.format,
    totalParsed: input.conversations.length,
    importedCount,
    skippedDuplicates,
    emptySkipped,
    totalMessages,
    dryRun,
    errors,
  };
}

export async function importChatArchiveFile(input: {
  readonly store: FileSqliteSessionStore;
  readonly config: IrisDaemonConfig;
  readonly filePath: string;
  readonly originalName?: string;
  readonly format?: ImportFormat;
  readonly dryRun?: boolean;
  readonly archivedMode?: ImportArchiveMode;
  readonly archived?: boolean | "preserve";
}): Promise<ImportSummary> {
  const archive = await readChatArchive({
    filePath: input.filePath,
    ...(input.format === undefined ? {} : { format: input.format }),
    ...(input.originalName === undefined
      ? {}
      : { originalName: input.originalName }),
  });

  return importParsedConversations({
    store: input.store,
    config: input.config,
    conversations: archive.conversations,
    format: archive.format,
    ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
    ...(input.archivedMode === undefined
      ? {}
      : { archivedMode: input.archivedMode }),
    ...(input.archived === undefined ? {} : { archived: input.archived }),
    initialErrors: archive.errors,
  });
}
