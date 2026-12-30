import { createHash } from "node:crypto";
import { ExternalChatSourceSchema } from "@shepherdjerred/iris-protocol/sessions";
import { z } from "zod";

const NonNegativeIntSchema = z.number().int().nonnegative();

export const ImportFormatSchema = z.enum([
  "auto",
  "chatgpt",
  "claude",
  "gemini",
]);
export type ImportFormat = z.infer<typeof ImportFormatSchema>;

export const ImportArchiveModeSchema = z.enum([
  "preserve",
  "archive_all",
  "active_all",
]);
export type ImportArchiveMode = z.infer<typeof ImportArchiveModeSchema>;

export const ImportedMessageSchema = z.object({
  id: z.string().min(1),
  parentMessageId: z.string().nullable(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  reasoning: z.string().optional(),
  createdAt: z.iso.datetime(),
  modelId: z.string().min(1).optional(),
});
export type ImportedMessage = z.infer<typeof ImportedMessageSchema>;

export const ImportedConversationSchema = z.object({
  externalSource: ExternalChatSourceSchema,
  externalId: z.string().min(1),
  title: z.string().min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  modelId: z.string().min(1).optional(),
  archived: z.boolean().optional(),
  messages: z.array(ImportedMessageSchema).readonly(),
});
export type ImportedConversation = z.infer<typeof ImportedConversationSchema>;

export const ImportSummarySchema = z.object({
  format: ImportFormatSchema,
  dryRun: z.boolean(),
  totalParsed: NonNegativeIntSchema,
  importedCount: NonNegativeIntSchema,
  skippedDuplicates: NonNegativeIntSchema,
  emptySkipped: NonNegativeIntSchema,
  totalMessages: NonNegativeIntSchema,
  errors: z.array(z.string()).readonly(),
});
export type ImportSummary = z.infer<typeof ImportSummarySchema>;

export type ParsedArchiveResult = {
  readonly conversations: readonly ImportedConversation[];
  readonly errors: readonly string[];
};

const UnknownArraySchema = z.array(z.unknown());

export function firstNonEmpty(
  ...values: readonly (string | null | undefined)[]
): string {
  for (const value of values) {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "") return trimmed;
    }
  }
  return "";
}

export function parseJsonArray(
  raw: string,
  label: string,
):
  | { readonly ok: true; readonly items: readonly unknown[] }
  | { readonly ok: false; readonly error: string } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `${label}: invalid JSON (${detail})` };
  }
  const checked = UnknownArraySchema.safeParse(decoded);
  if (!checked.success) {
    return { ok: false, error: `${label}: expected a top-level JSON array` };
  }
  return { ok: true, items: checked.data };
}

export function parseJsonConversations<T>(input: {
  readonly rawJson: string;
  readonly label: string;
  readonly entityName: string;
  readonly schema: z.ZodType<T>;
  readonly convert: (
    item: T,
    index: number,
    nowIso: string,
  ) => ImportedConversation;
}): ParsedArchiveResult {
  const parsedArray = parseJsonArray(input.rawJson, input.label);
  if (!parsedArray.ok) {
    return { conversations: [], errors: [parsedArray.error] };
  }
  const nowIso = new Date().toISOString();
  const conversations: ImportedConversation[] = [];
  const errors: string[] = [];
  for (const [idx, item] of parsedArray.items.entries()) {
    const parsed = input.schema.safeParse(item);
    if (!parsed.success) {
      errors.push(
        `${input.label}[${String(idx)}]: invalid ${input.entityName}`,
      );
      continue;
    }
    conversations.push(input.convert(parsed.data, idx, nowIso));
  }
  return { conversations, errors };
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function toIsoFromUnixSeconds(
  seconds: number | null | undefined,
  fallback: string,
): string {
  if (
    typeof seconds !== "number" ||
    !Number.isFinite(seconds) ||
    seconds <= 0
  ) {
    return fallback;
  }
  const ms = seconds > 1e12 ? seconds : seconds * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

export function toIsoFromString(
  raw: string | null | undefined,
  fallback: string,
): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    return fallback;
  }
  const ms = Date.parse(raw.trim());
  if (!Number.isFinite(ms)) return fallback;
  return new Date(ms).toISOString();
}

export function normalizeTitle(
  raw: string | null | undefined,
  fallback: string,
): string {
  if (typeof raw !== "string") return fallback;
  const firstLine = raw
    .trim()
    .split(/\r?\n/u)[0]
    ?.replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 120);
  return firstLine !== undefined && firstLine !== "" ? firstLine : fallback;
}

export function deriveTitleFromMessages(
  messages: readonly ImportedMessage[],
  fallback: string,
): string {
  const firstUser = messages.find(
    (msg) => msg.role === "user" && msg.text.trim() !== "",
  );
  const candidate = firstUser ?? messages.find((msg) => msg.text.trim() !== "");
  return normalizeTitle(candidate?.text, fallback);
}
