import type {
  BrokerResponse,
  ChatMetaOp,
} from "@shepherdjerred/iris-protocol/approvals";
import { resolveActiveBranch } from "@shepherdjerred/iris-protocol/branch";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import type { SessionMeta, Tag } from "@shepherdjerred/iris-protocol/sessions";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { listScratchFiles } from "#src/store/scratch-files.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type StartChatTurnFn = (input: {
  readonly session: SessionMeta;
  readonly parentUserMessageId: string;
  readonly modelId: string;
}) => Promise<{ readonly streamId: string; readonly messageId: string }>;

type ChatMetaContext = {
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly callerSessionId: string;
  readonly startChatTurn?: StartChatTurnFn | undefined;
  readonly isAutonomous?: boolean | undefined;
  readonly asJson: boolean;
};

function failOutput(error: string): BrokerResponse {
  return { ok: false, exitCode: 1, error };
}

function okOutput(
  data: unknown,
  text: string,
  asJson: boolean,
): BrokerResponse {
  return {
    ok: true,
    exitCode: 0,
    stdout: asJson ? `${JSON.stringify(data, null, 2)}\n` : `${text}\n`,
  };
}

const DEFAULT_TAG_PALETTE = [
  "#c2593a",
  "#c6862e",
  "#4b8a64",
  "#2f848c",
  "#3b6fd8",
  "#8055b8",
  "#c04d78",
  "#64748b",
] as const;

function pickPaletteColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash =
      (hash * 31 + (name.codePointAt(i) ?? 0)) % DEFAULT_TAG_PALETTE.length;
  }
  return DEFAULT_TAG_PALETTE[Math.abs(hash)] ?? "#64748b";
}

function resolveTagId(tags: readonly Tag[], query: string): Tag | undefined {
  const lower = query.trim().toLowerCase();
  return tags.find(
    (t) => t.id === query.trim() || t.name.toLowerCase() === lower,
  );
}

async function resolveOrCreateTag(
  ctx: ChatMetaContext,
  rawName: string,
): Promise<Tag> {
  const existing = resolveTagId(ctx.store.tags.list(), rawName);
  if (existing !== undefined) return existing;
  const trimmed = rawName.trim();
  return ctx.store.tags.create({
    name: trimmed,
    color: pickPaletteColor(trimmed.toLowerCase()),
  });
}

function formatMessageText(msg: IrisMessage): string {
  const chunks: string[] = [];
  for (const part of msg.parts) {
    if (part.type === "text" && part.text.trim() !== "") {
      chunks.push(part.text.trim());
    } else if (part.type === "file") {
      chunks.push(`[file: ${part.name}]`);
    } else if (part.type === "tool") {
      chunks.push(`[tool ${part.toolName}: ${part.summary ?? part.state}]`);
    }
  }
  return chunks.join("\n");
}

function handleList(
  ctx: ChatMetaContext,
  op: Extract<ChatMetaOp, { op: "list" }>,
): BrokerResponse {
  const tags = ctx.store.tags.list();
  const tagsById = new Map(tags.map((t) => [t.id, t.name]));
  let tagMatchId: string | undefined;
  if (op.tag !== undefined) {
    const matched = resolveTagId(tags, op.tag);
    if (matched === undefined) return failOutput(`Unknown tag: ${op.tag}`);
    tagMatchId = matched.id;
  }

  const sessions = ctx.store
    .listSessions()
    .filter((s) => op.includeArchived || s.archivedAt === null)
    .filter((s) => tagMatchId === undefined || s.tagIds.includes(tagMatchId))
    .slice(0, op.limit);

  const items = sessions.map((s) => ({
    id: s.id,
    kind: s.kind,
    title: s.title,
    modelId: s.modelId,
    pinned: s.pinned,
    archived: s.archivedAt !== null,
    tags: s.tagIds.flatMap((id) => {
      const name = tagsById.get(id);
      return name === undefined ? [] : [name];
    }),
    unreadCount: s.unreadCount,
    updatedAt: s.updatedAt,
  }));
  const lines = items.map((s) => {
    const tagStr = s.tags.length > 0 ? ` [${s.tags.join(", ")}]` : "";
    const archStr = s.archived ? " (archived)" : "";
    return `${s.id}  ${s.title}${tagStr}${archStr}  (${s.updatedAt.slice(0, 16)})`;
  });
  return okOutput(
    { count: items.length, chats: items },
    lines.length === 0 ? "No chats matched." : lines.join("\n"),
    ctx.asJson,
  );
}

function handleSearch(
  ctx: ChatMetaContext,
  op: Extract<ChatMetaOp, { op: "search" }>,
): BrokerResponse {
  const sessionsById = new Map(ctx.store.listSessions().map((s) => [s.id, s]));
  const hits = ctx.store.search.search({
    query: op.query,
    includeArchived: op.includeArchived,
    limit: op.limit,
    sessionsById,
  });
  const lines = hits.map(
    (h) =>
      `${h.sessionId} (${h.sessionTitle}) [${h.role} ${h.createdAt.slice(0, 10)}]: ${h.snippet.replaceAll(/[\u{E000}\u{E001}]/gu, "")}`,
  );
  return okOutput(
    { query: op.query, count: hits.length, hits },
    lines.length === 0 ? `No hits for "${op.query}".` : lines.join("\n"),
    ctx.asJson,
  );
}

async function handleRead(
  ctx: ChatMetaContext,
  op: Extract<ChatMetaOp, { op: "read" }>,
): Promise<BrokerResponse> {
  const meta = ctx.store.getSession(op.targetSessionId);
  if (meta === null) return failOutput(`Chat not found: ${op.targetSessionId}`);
  const [{ messages }, scratchFiles] = await Promise.all([
    ctx.store.loadSessionState(meta.id),
    listScratchFiles(ctx.store.getSessionScratchDir(meta.id)),
  ]);
  const branch = resolveActiveBranch(messages)
    .map((entry) => entry.message)
    .slice(-op.tail);
  const tagsById = new Map(ctx.store.tags.list().map((t) => [t.id, t.name]));
  const tagNames = meta.tagIds.flatMap((id) => {
    const n = tagsById.get(id);
    return n === undefined ? [] : [n];
  });
  const formattedMessages = branch.map((m) => ({
    id: m.id,
    role: m.role,
    createdAt: m.createdAt,
    text: formatMessageText(m).slice(0, 4000),
  }));
  const payload = {
    session: {
      id: meta.id,
      kind: meta.kind,
      title: meta.title,
      modelId: meta.modelId,
      tags: tagNames,
      scratchDir: ctx.store.getSessionScratchDir(meta.id),
      scratchFiles: scratchFiles.map((f) => f.relativePath),
      updatedAt: meta.updatedAt,
    },
    messages: formattedMessages,
  };
  const header = `# ${meta.title} (${meta.id})${tagNames.length > 0 ? ` [${tagNames.join(", ")}]` : ""}\nScratch files (${String(scratchFiles.length)}): ${
    scratchFiles
      .slice(0, 10)
      .map((f) => f.relativePath)
      .join(", ") || "none"
  }`;
  const body = formattedMessages
    .map((m) => `[${m.role} ${m.createdAt.slice(0, 16)}]\n${m.text}`)
    .join("\n\n");
  return okOutput(payload, `${header}\n\n${body}`, ctx.asJson);
}

async function appendCrossChatUserMessage(
  ctx: ChatMetaContext,
  target: SessionMeta,
  rawText: string,
  run: boolean,
): Promise<{
  readonly messageId: string;
  readonly streamId: string | null;
}> {
  const caller = ctx.store.getSession(ctx.callerSessionId);
  const fromLabel =
    caller === null ? ctx.callerSessionId : `${caller.title} (${caller.id})`;
  const text = `[Message from chat "${fromLabel}"]\n\n${rawText}`;
  const { messages } = await ctx.store.loadSessionState(target.id);
  const parentMessageId = messages.at(-1)?.id ?? null;
  const now = new Date().toISOString();
  const messageId = `msg-${crypto.randomUUID().slice(0, 10)}`;
  const seq = ctx.store.nextSeq(target.id);
  const userMessage: IrisMessage = {
    id: messageId,
    localKey: messageId,
    sessionId: target.id,
    parentMessageId,
    role: "user",
    source: "ui_action",
    status: "complete",
    createdAt: now,
    updatedAt: now,
    seq,
    parts: [{ type: "text", partId: `txt-${messageId}`, text, state: "done" }],
  };
  await ctx.store.appendEvent({
    seq,
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: target.id,
    timestamp: now,
    type: "message_created",
    message: userMessage,
  });
  const updatedMeta: SessionMeta = {
    ...target,
    archivedAt: null,
    unreadCount: target.unreadCount + 1,
    updatedAt: now,
  };
  await ctx.store.saveSessionMeta(updatedMeta);

  let streamId: string | null = null;
  if (run && ctx.startChatTurn !== undefined) {
    const started = await ctx.startChatTurn({
      session: updatedMeta,
      parentUserMessageId: messageId,
      modelId: updatedMeta.modelId,
    });
    streamId = started.streamId;
  }
  return { messageId, streamId };
}

async function handleCreate(
  ctx: ChatMetaContext,
  op: Extract<ChatMetaOp, { op: "create" }>,
): Promise<BrokerResponse> {
  let tagIds: string[] = [];
  if (op.tag !== undefined && op.tag.trim() !== "") {
    const resolved = await resolveOrCreateTag(ctx, op.tag);
    tagIds = [resolved.id];
  }
  const created = await ctx.store.createTopic({
    title: op.title,
    modelId: ctx.config.defaultDeepModel,
    modelTier: "deep",
    ephemeral: false,
  });
  const session = tagIds.length > 0 ? { ...created, tagIds } : created;
  if (tagIds.length > 0) await ctx.store.saveSessionMeta(session);

  let sent: {
    readonly messageId: string;
    readonly streamId: string | null;
  } | null = null;
  if (op.message !== undefined && op.message.trim() !== "") {
    sent = await appendCrossChatUserMessage(
      ctx,
      session,
      op.message.trim(),
      op.run,
    );
  }
  const payload = {
    sessionId: session.id,
    title: session.title,
    ...sent,
  };
  return okOutput(
    payload,
    `Created chat ${session.id} ("${session.title}")${sent === null ? "" : sent.streamId === null ? " with initial message" : ` and started run ${sent.streamId}`}`,
    ctx.asJson,
  );
}

async function handleSend(
  ctx: ChatMetaContext,
  op: Extract<ChatMetaOp, { op: "send" }>,
): Promise<BrokerResponse> {
  if (op.run) {
    return failOutput(
      "Cross-chat send cannot start a turn in an existing chat; omit --run to deliver the message for Jerred",
    );
  }
  if (op.targetSessionId === ctx.callerSessionId) {
    return failOutput(
      "Cannot send a cross-chat message to the current chat itself",
    );
  }
  const target = ctx.store.getSession(op.targetSessionId);
  if (target === null) {
    return failOutput(`Chat not found: ${op.targetSessionId}`);
  }
  const result = await appendCrossChatUserMessage(
    ctx,
    target,
    op.message,
    false,
  );
  return okOutput(
    { sessionId: target.id, title: target.title, ...result },
    `Sent message ${result.messageId} to "${target.title}" (${target.id})`,
    ctx.asJson,
  );
}

async function handleTag(
  ctx: ChatMetaContext,
  op: Extract<ChatMetaOp, { op: "tag" }>,
): Promise<BrokerResponse> {
  const target = ctx.store.getSession(op.targetSessionId);
  if (target === null) {
    return failOutput(`Chat not found: ${op.targetSessionId}`);
  }
  const nextIds = new Set(target.tagIds);
  for (const name of op.add) {
    if (name.trim() === "") continue;
    const resolved = await resolveOrCreateTag(ctx, name);
    nextIds.add(resolved.id);
  }
  const allTags = ctx.store.tags.list();
  for (const name of op.remove) {
    const found = resolveTagId(allTags, name);
    if (found !== undefined) nextIds.delete(found.id);
  }
  const updated = { ...target, tagIds: [...nextIds] };
  await ctx.store.saveSessionMeta(updated);
  const tagNames = allTags.filter((t) => nextIds.has(t.id)).map((t) => t.name);
  return okOutput(
    { sessionId: target.id, tags: tagNames },
    `Updated tags on "${target.title}" (${target.id}): ${tagNames.join(", ") || "(none)"}`,
    ctx.asJson,
  );
}

export async function handleChatMetaBrokerRequest(
  ctx: ChatMetaContext,
  op: ChatMetaOp,
): Promise<BrokerResponse> {
  if (
    ctx.isAutonomous === true &&
    (op.op === "create" || op.op === "send" || op.op === "tag")
  ) {
    return failOutput(
      `Autonomous heartbeat runs cannot perform chat_meta "${op.op}"`,
    );
  }
  switch (op.op) {
    case "list":
      return handleList(ctx, op);
    case "search":
      return handleSearch(ctx, op);
    case "read":
      return handleRead(ctx, op);
    case "create":
      return handleCreate(ctx, op);
    case "send":
      return handleSend(ctx, op);
    case "tag":
      return handleTag(ctx, op);
  }
}
