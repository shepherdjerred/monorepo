import { z } from "zod";
import {
  deriveTitleFromMessages,
  firstNonEmpty,
  normalizeTitle,
  parseJsonConversations,
  sha256Hex,
  toIsoFromString,
  type ImportedConversation,
  type ImportedMessage,
  type ParsedArchiveResult,
} from "#src/import/import-types.ts";

const ClaudeContentBlockSchema = z.object({
  type: z.string().nullish(),
  text: z.string().nullish(),
  thinking: z.string().nullish(),
});

const ClaudeAttachmentSchema = z.object({
  file_name: z.string().nullish(),
  name: z.string().nullish(),
});

const ClaudeMessageSchema = z.object({
  uuid: z.string().nullish(),
  text: z.string().nullish(),
  content: z.array(ClaudeContentBlockSchema).nullish(),
  sender: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  attachments: z.array(ClaudeAttachmentSchema).nullish(),
  files: z.array(ClaudeAttachmentSchema).nullish(),
});

const ClaudeConversationSchema = z.object({
  uuid: z.string().nullish(),
  name: z.string().nullish(),
  created_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  is_archived: z.boolean().nullish(),
  archived_at: z.string().nullish(),
  chat_messages: z.array(ClaudeMessageSchema).nullish(),
});

type ClaudeContentBlock = z.infer<typeof ClaudeContentBlockSchema>;
type ClaudeMessage = z.infer<typeof ClaudeMessageSchema>;
type ClaudeConversation = z.infer<typeof ClaudeConversationSchema>;

function extractAttachmentNote(msg: ClaudeMessage): string {
  const names: string[] = [];
  for (const att of [...(msg.attachments ?? []), ...(msg.files ?? [])]) {
    const rawName = firstNonEmpty(att.file_name, att.name);
    if (rawName !== "" && !names.includes(rawName)) {
      names.push(rawName);
    }
  }
  return names.length === 0 ? "" : `[Attachments: ${names.join(", ")}]`;
}

function collectStructuredBlocks(blocks: readonly ClaudeContentBlock[]): {
  readonly textParts: readonly string[];
  readonly reasoningParts: readonly string[];
} {
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  for (const block of blocks) {
    if (block.type === "thinking") {
      const thought = firstNonEmpty(block.thinking, block.text);
      if (thought !== "") reasoningParts.push(thought);
    } else if (block.type === "text") {
      const body = firstNonEmpty(block.text);
      if (body !== "") textParts.push(body);
    }
  }
  return { textParts, reasoningParts };
}

function extractMessageParts(msg: ClaudeMessage): {
  readonly text: string;
  readonly reasoning: string | undefined;
} {
  const { textParts, reasoningParts } = collectStructuredBlocks(
    msg.content ?? [],
  );
  let text =
    textParts.length > 0 ? textParts.join("\n\n") : firstNonEmpty(msg.text);
  const attachmentNote = extractAttachmentNote(msg);
  if (attachmentNote !== "") {
    text = text === "" ? attachmentNote : `${text}\n\n${attachmentNote}`;
  }
  return {
    text,
    reasoning:
      reasoningParts.length > 0 ? reasoningParts.join("\n\n") : undefined,
  };
}

function mapClaudeRole(
  sender: string | null | undefined,
): "user" | "assistant" | null {
  if (sender === "human") return "user";
  if (sender === "assistant") return "assistant";
  return null;
}

function convertClaudeMessage(
  rawMsg: ClaudeMessage,
  msgIdx: number,
  convCreatedAt: string,
  prevId: string | null,
): ImportedMessage | null {
  const role = mapClaudeRole(rawMsg.sender);
  if (role === null) return null;
  const { text, reasoning } = extractMessageParts(rawMsg);
  if (text === "" && reasoning === undefined) return null;
  const id = firstNonEmpty(rawMsg.uuid, `claude-m-${String(msgIdx + 1)}`);
  return {
    id,
    parentMessageId: prevId,
    role,
    text,
    ...(reasoning === undefined ? {} : { reasoning }),
    createdAt: toIsoFromString(rawMsg.created_at, convCreatedAt),
  };
}

function parseSingleConversation(
  conv: ClaudeConversation,
  index: number,
  nowIso: string,
): ImportedConversation {
  const convCreatedAt = toIsoFromString(conv.created_at, nowIso);
  const messages: ImportedMessage[] = [];
  let prevId: string | null = null;

  for (const [msgIdx, rawMsg] of (conv.chat_messages ?? []).entries()) {
    const converted = convertClaudeMessage(
      rawMsg,
      msgIdx,
      convCreatedAt,
      prevId,
    );
    if (converted === null) continue;
    messages.push(converted);
    prevId = converted.id;
  }

  const firstMsgTime = messages[0]?.createdAt ?? nowIso;
  const lastMsgTime = messages.at(-1)?.createdAt ?? firstMsgTime;
  const createdAt = toIsoFromString(conv.created_at, firstMsgTime);
  const updatedAt = toIsoFromString(conv.updated_at, lastMsgTime);
  const rawUuid = firstNonEmpty(conv.uuid);
  const externalId =
    rawUuid === ""
      ? `claude-${sha256Hex(`${String(index)}\0${createdAt}\0${conv.name ?? ""}`).slice(0, 32)}`
      : rawUuid;

  return {
    externalSource: "claude",
    externalId,
    title: normalizeTitle(
      conv.name,
      deriveTitleFromMessages(messages, "Claude Conversation"),
    ),
    createdAt,
    updatedAt,
    archived:
      conv.is_archived === true || (conv.archived_at ?? "").trim() !== "",
    messages,
  };
}

export function parseClaudeJson(
  rawJson: string,
  label = "conversations.json",
): ParsedArchiveResult {
  return parseJsonConversations({
    rawJson,
    label,
    entityName: "Claude conversation",
    schema: ClaudeConversationSchema,
    convert: parseSingleConversation,
  });
}
