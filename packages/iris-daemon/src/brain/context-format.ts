import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { getModel } from "@shepherdjerred/llm-models";
import type {
  AssistantContent,
  ModelMessage,
  ToolContent,
  ToolResultPart,
  UserContent,
} from "ai";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { resolveSafeDiskFilePath } from "#src/server/attachments.ts";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_FILE_BYTES = 18 * 1024 * 1024;
const IMAGE_TOKENS_ESTIMATE = 1200;
const MAX_TOOL_INPUT_SUMMARY_CHARS = 800;
const MAX_TOOL_OUTPUT_SUMMARY_CHARS = 4000;
const BASE64_DATA_URI_RE = /data:[^;\s]+;base64,[A-Za-z0-9+/=]{128,}/gu;
const RAW_BASE64_BLOB_RE = /^[A-Za-z0-9+/=]{256,}$/u;

export const IN_FLIGHT_ENTRY_ID_PREFIX = "in-flight-";

const ALLOWED_IMAGE_EXTS: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const ALLOWED_MULTIMODAL_FILE_EXTS: Readonly<
  Record<
    string,
    { readonly mediaType: string; readonly modality: "pdf" | "audio" | "video" }
  >
> = {
  ".pdf": { mediaType: "application/pdf", modality: "pdf" },
  ".mp3": { mediaType: "audio/mpeg", modality: "audio" },
  ".wav": { mediaType: "audio/wav", modality: "audio" },
  ".ogg": { mediaType: "audio/ogg", modality: "audio" },
  ".m4a": { mediaType: "audio/mp4", modality: "audio" },
  ".flac": { mediaType: "audio/flac", modality: "audio" },
  ".mp4": { mediaType: "video/mp4", modality: "video" },
  ".webm": { mediaType: "video/webm", modality: "video" },
  ".mov": { mediaType: "video/quicktime", modality: "video" },
};

export const ContextImageRefSchema = z.object({
  path: z.string().min(1),
  mediaType: z.string().optional(),
});
export type ContextImageRef = z.infer<typeof ContextImageRefSchema>;
export const ContextEntrySchema = z.object({
  id: z.string().optional(),
  role: z.enum(["user", "assistant"]),
  text: z.string().default(""),
  images: z.array(ContextImageRefSchema).optional(),
});
export type ContextEntry = z.infer<typeof ContextEntrySchema>;
export const EditableContextFileSchema = z.object({
  version: z.literal(1).default(1),
  messages: z.array(ContextEntrySchema),
});
export const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");
export function parseJsonUnknown(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
export function estimateEntriesTokens(
  entries: readonly ContextEntry[],
): number {
  let total = 0;
  for (const entry of entries) {
    total += Math.ceil(entry.text.length / 3.6) + 8;
    total += (entry.images?.length ?? 0) * IMAGE_TOKENS_ESTIMATE;
  }
  return total;
}

function summarizeIrisMessageText(msg: IrisMessage): string {
  const blocks: string[] = [];
  for (const part of msg.parts) {
    if (part.type === "text" && part.text.trim() !== "") blocks.push(part.text);
    else if (part.type === "tool") {
      const err = part.modelErrorText ?? part.uiErrorText;
      const body = err === undefined ? (part.preview ?? "") : `ERROR: ${err}`;
      blocks.push(
        `[Tool ${part.toolName} (${part.state})]\n${body.slice(0, 4000)}`,
      );
    } else if (part.type === "ui_widget") {
      const st =
        part.persistedState === undefined
          ? ""
          : ` state=${JSON.stringify(part.persistedState)}`;
      blocks.push(
        `[Rendered Iris UI widget ${part.widgetId}: ${part.fallbackMarkdown}${st}]`,
      );
    }
  }
  return blocks.join("\n\n").trim();
}

export function irisMessageToContextEntry(
  msg: IrisMessage,
  sessionDir: string,
): ContextEntry | null {
  if (msg.role === "system") return null;
  const baseText = summarizeIrisMessageText(msg);
  const textParts: string[] = baseText === "" ? [] : [baseText];
  const images: ContextImageRef[] = [];
  for (const part of msg.parts) {
    if (part.type !== "file") continue;
    const absPath = path.join(sessionDir, part.blobRef);
    const ext = path.extname(absPath).toLowerCase();
    if (
      ALLOWED_IMAGE_EXTS[ext] !== undefined ||
      ALLOWED_MULTIMODAL_FILE_EXTS[ext] !== undefined
    )
      images.push({ path: absPath, mediaType: part.mediaType });
    if (ALLOWED_IMAGE_EXTS[ext] === undefined) {
      textParts.push(
        `[Attached file: ${part.name} (${part.mediaType}, ${String(part.sizeBytes)} bytes) at ${absPath}]`,
      );
    }
  }
  const text = textParts.join("\n\n");
  if (text === "" && images.length === 0) return null;
  return {
    id: msg.id,
    role: msg.role,
    text,
    ...(images.length === 0 ? {} : { images }),
  };
}

async function resolveAttachment(
  cfg: IrisDaemonConfig,
  dir: string,
  rawPath: string,
  modelId: string | undefined,
): Promise<{ readonly absPath: string; readonly mediaType: string } | null> {
  const ext = path.extname(rawPath).toLowerCase();
  let max = MAX_IMAGE_BYTES;
  let mediaType = ALLOWED_IMAGE_EXTS[ext];
  if (mediaType === undefined) {
    const multi = ALLOWED_MULTIMODAL_FILE_EXTS[ext];
    if (multi === undefined) return null;
    if (multi.modality !== "pdf") {
      const mods =
        modelId === undefined
          ? []
          : (getModel(modelId)?.capabilities.inputModalities ?? []);
      if (!mods.includes(multi.modality)) return null;
    }
    max = MAX_MEDIA_FILE_BYTES;
    mediaType = multi.mediaType;
  }
  const safe = await resolveSafeDiskFilePath(cfg, dir, rawPath, max);
  return safe === null ? null : { absPath: safe.absPath, mediaType };
}
type UserModelPart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "file";
      readonly data: Uint8Array;
      readonly mediaType: string;
    };
export async function entriesToModelMessages(
  entries: readonly ContextEntry[],
  cfg: IrisDaemonConfig,
  dir: string,
  modelId?: string,
): Promise<ModelMessage[]> {
  const result: ModelMessage[] = [];
  for (const entry of entries) {
    const imgs = entry.images ?? [];
    if (entry.role === "assistant" || imgs.length === 0) {
      if (entry.text !== "")
        result.push({ role: entry.role, content: entry.text });
      continue;
    }
    const parts: UserModelPart[] =
      entry.text === "" ? [] : [{ type: "text", text: entry.text }];
    for (const img of imgs) {
      const safe = await resolveAttachment(cfg, dir, img.path, modelId);
      if (safe === null) continue;
      const bytes = new Uint8Array(await readFile(safe.absPath));
      parts.push({ type: "file", data: bytes, mediaType: safe.mediaType });
    }
    if (parts.length > 0) result.push({ role: "user", content: parts });
  }
  return result;
}

const BufferJsonSchema = z.object({
  type: z.literal("Buffer"),
  data: z.array(z.number()),
});
const ToolContentItemSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  mediaType: z.string().optional(),
  filename: z.string().optional(),
  url: z.string().optional(),
});
const isPersistedEntry = (e: ContextEntry): boolean =>
  !(e.id?.startsWith(IN_FLIGHT_ENTRY_ID_PREFIX) ?? false);
function sanitizeText(raw: string, maxChars: number): string {
  const cleaned = raw.replaceAll(BASE64_DATA_URI_RE, "[base64 omitted]");
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}
function jsonReplacer(_key: string, val: unknown): unknown {
  if (
    val instanceof Uint8Array ||
    ArrayBuffer.isView(val) ||
    BufferJsonSchema.safeParse(val).success
  )
    return "[binary omitted]";
  if (typeof val !== "string") return val;
  const isData = val.length > 128 && /^data:[^;\s]+;base64,/u.test(val);
  const isBlob =
    val.length > 1024 && RAW_BASE64_BLOB_RE.test(val.slice(0, 256));
  return isData || isBlob ? "[base64 omitted]" : val;
}
function summarizeJson(val: unknown, maxChars: number): string {
  if (val === undefined) return "";
  if (typeof val === "string") return sanitizeText(val, maxChars);
  try {
    return sanitizeText(JSON.stringify(val, jsonReplacer), maxChars);
  } catch {
    return "[unserializable]";
  }
}
function formatToolContentItem(raw: unknown): string[] {
  const parsed = ToolContentItemSchema.safeParse(raw);
  if (!parsed.success) return [];
  const { type, text, filename, mediaType, url } = parsed.data;
  if (type === "text") return (text ?? "").trim() === "" ? [] : [text ?? ""];
  if (type === "file" || type === "file-data")
    return [`[File: ${filename ?? "file"} (${mediaType ?? "bin"})]`];
  if (type === "image-data") return [`[Image (${mediaType ?? "image"})]`];
  if (type === "image-url" || type === "file-url")
    return [`[URL: ${url ?? ""}]`];
  return [`[${type}]`];
}
function formatToolResultBlock(part: ToolResultPart): string {
  const cap = MAX_TOOL_OUTPUT_SUMMARY_CHARS;
  const out = part.output;
  const ok = (b: string) => `[Tool ${part.toolName} (output_available)]\n${b}`;
  const err = (b: string) => `[Tool ${part.toolName} (output_error)]\n${b}`;
  const s = (v: string) => sanitizeText(v, cap);
  const j = (v: unknown) => summarizeJson(v, cap);
  if (out.type === "text") return ok(s(out.value));
  if (out.type === "json") return ok(j(out.value));
  if (out.type === "error-text") return err(`ERROR: ${s(out.value)}`);
  if (out.type === "error-json") return err(`ERROR: ${j(out.value)}`);
  if (out.type === "execution-denied")
    return err(`DENIED: ${s(out.reason ?? "Tool denied")}`);
  return ok(s(out.value.flatMap((i) => formatToolContentItem(i)).join("\n")));
}
function extractUserContent(
  content: UserContent,
): { readonly plain: string; readonly fallback: string } | null {
  if (typeof content === "string") {
    const t = content.trim();
    const m =
      t.startsWith("[meter] turn=") || t.startsWith("[meter] mid-turn ");
    return m ? null : { plain: t, fallback: t };
  }
  const plain: string[] = [];
  const all: string[] = [];
  for (const p of content) {
    if (p.type === "text" && p.text.trim() !== "") {
      plain.push(p.text);
      all.push(p.text);
    } else if (p.type === "image")
      all.push(`[Image (${p.mediaType ?? "image"})]`);
    else if (p.type === "file")
      all.push(`[File: ${p.filename ?? "file"} (${p.mediaType})]`);
  }
  return {
    plain: plain.join("\n\n").trim(),
    fallback: all.join("\n\n").trim(),
  };
}
function formatAssistantPart(
  p: Exclude<AssistantContent, string>[number],
): string[] {
  if (p.type === "text") return p.text.trim() === "" ? [] : [p.text];
  if (p.type === "tool-call") {
    const args = summarizeJson(p.input, MAX_TOOL_INPUT_SUMMARY_CHARS);
    const hdr = `[Tool call ${p.toolName}]`;
    return [args === "" ? hdr : `${hdr}\n${args}`];
  }
  if (p.type === "tool-result") return [formatToolResultBlock(p)];
  if (p.type === "file")
    return [`[File: ${p.filename ?? "file"} (${p.mediaType})]`];
  if (p.type === "tool-approval-request")
    return [`[Tool approval requested: ${p.toolCallId}]`];
  return [];
}
function summarizeAssistantText(content: AssistantContent): string {
  return typeof content === "string"
    ? content.trim()
    : content
        .flatMap((p) => formatAssistantPart(p))
        .join("\n\n")
        .trim();
}
function formatToolPart(p: ToolContent[number]): string {
  if (p.type === "tool-result") return formatToolResultBlock(p);
  const why = p.reason === undefined ? "" : `: ${p.reason}`;
  return `[Tool approval ${p.approved ? "approved" : "denied"}${why}]`;
}
export function modelMessagesToContextEntries(
  messages: readonly ModelMessage[],
  options?: {
    readonly existingEntries?: readonly ContextEntry[];
    readonly tagInFlight?: boolean;
  },
): ContextEntry[] {
  const persisted = (options?.existingEntries ?? []).filter((e) =>
    isPersistedEntry(e),
  );
  const tag = options?.tagInFlight === true;
  const entries: ContextEntry[] = [];
  let existingIdx = 0;
  let seq = 0;
  let lastAsst = false;
  const push = (role: "user" | "assistant", text: string): void => {
    const id = tag ? `${IN_FLIGHT_ENTRY_ID_PREFIX}${String(seq)}` : undefined;
    if (tag) seq += 1;
    entries.push(id === undefined ? { role, text } : { id, role, text });
    lastAsst = role === "assistant";
  };
  const match = (role: "user" | "assistant", text: string): boolean => {
    for (let idx = existingIdx; idx < persisted.length; idx += 1) {
      const item = persisted[idx];
      if (item?.role === role && item.text.trim() === text) {
        entries.push(item);
        existingIdx = idx + 1;
        lastAsst = false;
        return true;
      }
    }
    existingIdx = persisted.length;
    return false;
  };
  const appendTool = (content: ToolContent): void => {
    existingIdx = persisted.length;
    const text = content
      .map((p) => formatToolPart(p))
      .join("\n\n")
      .trim();
    if (text === "") return;
    const prev = entries.at(-1);
    if (lastAsst && prev?.role === "assistant") {
      const merged = `${prev.text}\n\n${text}`;
      entries[entries.length - 1] = { ...prev, text: merged };
    } else push("assistant", text);
  };
  for (const msg of messages) {
    switch (msg.role) {
      case "user": {
        const u = extractUserContent(msg.content);
        if (u !== null && !match("user", u.plain) && u.fallback !== "")
          push("user", u.fallback);
        break;
      }
      case "assistant": {
        const text = summarizeAssistantText(msg.content);
        if (text !== "" && !match("assistant", text)) push("assistant", text);
        break;
      }
      case "tool":
        appendTool(msg.content);
        break;
      case "system":
        break;
    }
  }
  return entries;
}
