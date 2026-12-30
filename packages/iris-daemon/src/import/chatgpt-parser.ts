import { z } from "zod";
import {
  ChatGptContentSchema,
  extractChatGptContent,
  type ExtractedChatGptContent,
} from "#src/import/chatgpt-content.ts";
import {
  deriveTitleFromMessages,
  firstNonEmpty,
  normalizeTitle,
  parseJsonConversations,
  sha256Hex,
  toIsoFromUnixSeconds,
  type ImportedConversation,
  type ImportedMessage,
  type ParsedArchiveResult,
} from "#src/import/import-types.ts";

const ChatGptMessageSchema = z.object({
  id: z.string().nullish(),
  author: z.object({ role: z.string().nullish() }).nullish(),
  create_time: z.number().nullish(),
  content: ChatGptContentSchema.nullish(),
  metadata: z
    .object({
      model_slug: z.string().nullish(),
      is_visually_hidden_from_conversation: z.boolean().nullish(),
      is_user_system_message: z.boolean().nullish(),
    })
    .nullish(),
});

const ChatGptNodeSchema = z.object({
  id: z.string().nullish(),
  parent: z.string().nullish(),
  children: z.array(z.string()).nullish(),
  message: ChatGptMessageSchema.nullish(),
});

const ChatGptConversationSchema = z.object({
  id: z.string().nullish(),
  conversation_id: z.string().nullish(),
  title: z.string().nullish(),
  create_time: z.number().nullish(),
  update_time: z.number().nullish(),
  default_model_slug: z.string().nullish(),
  is_archived: z.boolean().nullish(),
  mapping: z.record(z.string(), ChatGptNodeSchema).nullish(),
});

type ChatGptNode = z.infer<typeof ChatGptNodeSchema>;
type ChatGptConversation = z.infer<typeof ChatGptConversationSchema>;

type PendingReasoning = {
  readonly nodeId: string;
  readonly createdAt: string;
  readonly modelId: string | undefined;
  readonly chunks: readonly string[];
};

type WalkState = {
  readonly mapping: Readonly<Record<string, ChatGptNode>>;
  readonly childrenByParent: ReadonlyMap<string, readonly string[]>;
  readonly fallbackIso: string;
  readonly visited: Set<string>;
  readonly emittedIds: Set<string>;
  readonly flushedPendingIds: Set<string>;
  readonly messages: ImportedMessage[];
};

function buildChildrenIndex(
  mapping: Readonly<Record<string, ChatGptNode>>,
): Map<string, string[]> {
  const index = new Map<string, string[]>();
  const link = (parentId: string, childId: string): void => {
    const existing = index.get(parentId);
    if (existing === undefined) {
      index.set(parentId, [childId]);
      return;
    }
    if (!existing.includes(childId)) existing.push(childId);
  };
  for (const [nodeId, node] of Object.entries(mapping)) {
    for (const childId of node.children ?? []) {
      if (mapping[childId] !== undefined) link(nodeId, childId);
    }
  }
  // 2026 ChatGPT exports leave `children: []` and populate only `parent` pointers.
  for (const [nodeId, node] of Object.entries(mapping)) {
    const parentId = node.parent;
    if (
      parentId !== null &&
      parentId !== undefined &&
      mapping[parentId] !== undefined
    ) {
      link(parentId, nodeId);
    }
  }
  return index;
}

type ResolvedVisibleNode = {
  readonly role: "user" | "assistant";
  readonly extracted: Exclude<
    ExtractedChatGptContent,
    { readonly kind: "skip" }
  >;
  readonly createdAt: string;
  readonly modelId: string | undefined;
  readonly preferredId: string;
};

function allocateMessageId(state: WalkState, preferred: string): string {
  if (!state.emittedIds.has(preferred)) {
    state.emittedIds.add(preferred);
    return preferred;
  }
  let suffix = 2;
  while (state.emittedIds.has(`${preferred}-${String(suffix)}`)) {
    suffix += 1;
  }
  const unique = `${preferred}-${String(suffix)}`;
  state.emittedIds.add(unique);
  return unique;
}

function flushPendingReasoning(
  state: WalkState,
  pending: PendingReasoning,
  parentMessageId: string | null,
): string {
  if (state.flushedPendingIds.has(pending.nodeId)) return pending.nodeId;
  const id = allocateMessageId(state, pending.nodeId);
  state.flushedPendingIds.add(pending.nodeId);
  state.messages.push({
    id,
    parentMessageId,
    role: "assistant",
    text: "",
    reasoning: pending.chunks.join("\n\n"),
    createdAt: pending.createdAt,
    ...(pending.modelId === undefined ? {} : { modelId: pending.modelId }),
  });
  return id;
}

function recurseChildren(
  state: WalkState,
  children: readonly string[],
  parentId: string | null,
  pending: PendingReasoning | null,
): void {
  if (children.length === 0) {
    if (pending !== null) flushPendingReasoning(state, pending, parentId);
    return;
  }
  for (const childId of children) {
    visitNode(state, childId, parentId, pending);
  }
}

function mergePending(
  existing: PendingReasoning | null,
  next: {
    readonly nodeId: string;
    readonly createdAt: string;
    readonly modelId: string | undefined;
    readonly chunk: string;
  },
): PendingReasoning {
  if (existing === null) {
    return {
      nodeId: next.nodeId,
      createdAt: next.createdAt,
      modelId: next.modelId,
      chunks: [next.chunk],
    };
  }
  return {
    nodeId: existing.nodeId,
    createdAt: existing.createdAt,
    modelId: existing.modelId ?? next.modelId,
    chunks: [...existing.chunks, next.chunk],
  };
}

function resolveVisibleNode(
  node: ChatGptNode,
  nodeId: string,
  fallbackIso: string,
): ResolvedVisibleNode | null {
  const msg = node.message;
  if (msg === null || msg === undefined) return null;
  if (
    msg.metadata?.is_visually_hidden_from_conversation === true ||
    msg.metadata?.is_user_system_message === true
  ) {
    return null;
  }
  const role = msg.author?.role;
  if (role !== "user" && role !== "assistant") return null;
  const extracted = extractChatGptContent(msg.content);
  if (extracted.kind === "skip") return null;
  const rawSlug = firstNonEmpty(msg.metadata?.model_slug);
  return {
    role,
    extracted,
    createdAt: toIsoFromUnixSeconds(msg.create_time, fallbackIso),
    modelId: rawSlug === "" ? undefined : rawSlug,
    preferredId: firstNonEmpty(msg.id, node.id, nodeId),
  };
}

function visitNode(
  state: WalkState,
  nodeId: string,
  lastKeptId: string | null,
  pending: PendingReasoning | null,
): void {
  if (state.visited.has(nodeId)) return;
  state.visited.add(nodeId);
  const node = state.mapping[nodeId];
  if (node === undefined) return;
  const children = state.childrenByParent.get(nodeId) ?? [];
  const visible = resolveVisibleNode(node, nodeId, state.fallbackIso);
  if (visible === null) {
    recurseChildren(state, children, lastKeptId, pending);
    return;
  }
  if (visible.extracted.kind === "thoughts") {
    const nextPending = mergePending(pending, {
      nodeId: visible.preferredId,
      createdAt: visible.createdAt,
      modelId: visible.modelId,
      chunk: visible.extracted.reasoning,
    });
    recurseChildren(state, children, lastKeptId, nextPending);
    return;
  }

  let effectiveParent = lastKeptId;
  let reasoning: string | undefined;
  if (pending !== null) {
    if (visible.role === "user") {
      effectiveParent = flushPendingReasoning(state, pending, lastKeptId);
    } else {
      reasoning = pending.chunks.join("\n\n");
    }
  }

  const emittedId = allocateMessageId(state, visible.preferredId);
  state.messages.push({
    id: emittedId,
    parentMessageId: effectiveParent,
    role: visible.role,
    text: visible.extracted.text,
    ...(reasoning === undefined ? {} : { reasoning }),
    createdAt: visible.createdAt,
    ...(visible.modelId === undefined ? {} : { modelId: visible.modelId }),
  });
  recurseChildren(state, children, emittedId, null);
}

function findRootNodeIds(
  mapping: Readonly<Record<string, ChatGptNode>>,
): string[] {
  const roots: string[] = [];
  for (const [key, node] of Object.entries(mapping)) {
    const parentId = node.parent;
    if (
      parentId === null ||
      parentId === undefined ||
      mapping[parentId] === undefined
    ) {
      roots.push(key);
    }
  }
  return roots;
}

function resolveConversationExternalId(
  conv: ChatGptConversation,
  index: number,
  createdAt: string,
): string {
  const explicit = firstNonEmpty(conv.conversation_id, conv.id);
  if (explicit !== "") return explicit;
  return `chatgpt-${sha256Hex(`${String(index)}\0${createdAt}\0${conv.title ?? ""}`).slice(0, 32)}`;
}

function resolveConversationModelId(
  conv: ChatGptConversation,
  messages: readonly ImportedMessage[],
): string | undefined {
  const explicit = firstNonEmpty(conv.default_model_slug);
  if (explicit !== "") return explicit;
  return messages.findLast((msg) => msg.modelId !== undefined)?.modelId;
}

function parseSingleConversation(
  conv: ChatGptConversation,
  index: number,
  nowIso: string,
): ImportedConversation {
  const mapping = conv.mapping ?? {};
  const state: WalkState = {
    mapping,
    childrenByParent: buildChildrenIndex(mapping),
    fallbackIso: toIsoFromUnixSeconds(conv.create_time, nowIso),
    visited: new Set<string>(),
    emittedIds: new Set<string>(),
    flushedPendingIds: new Set<string>(),
    messages: [],
  };
  for (const rootId of findRootNodeIds(mapping)) {
    visitNode(state, rootId, null, null);
  }
  const firstMsgTime = state.messages[0]?.createdAt ?? nowIso;
  const lastMsgTime = state.messages.at(-1)?.createdAt ?? firstMsgTime;
  const createdAt = toIsoFromUnixSeconds(conv.create_time, firstMsgTime);
  const updatedAt = toIsoFromUnixSeconds(conv.update_time, lastMsgTime);
  const modelId = resolveConversationModelId(conv, state.messages);
  return {
    externalSource: "chatgpt",
    externalId: resolveConversationExternalId(conv, index, createdAt),
    title: normalizeTitle(
      conv.title,
      deriveTitleFromMessages(state.messages, "ChatGPT Conversation"),
    ),
    createdAt,
    updatedAt,
    archived: conv.is_archived === true,
    ...(modelId === undefined ? {} : { modelId }),
    messages: state.messages,
  };
}

export function parseChatGptJson(
  rawJson: string,
  label = "conversations.json",
): ParsedArchiveResult {
  return parseJsonConversations({
    rawJson,
    label,
    entityName: "ChatGPT conversation",
    schema: ChatGptConversationSchema,
    convert: parseSingleConversation,
  });
}
