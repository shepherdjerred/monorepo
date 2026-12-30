import { z } from "zod";
import { firstNonEmpty } from "#src/import/import-types.ts";

const ChatGptThoughtEntrySchema = z.object({
  summary: z.string().nullish(),
  content: z.string().nullish(),
});

const ChatGptMediaPartSchema = z.object({
  content_type: z.string().nullish(),
  text: z.string().nullish(),
});

export const ChatGptContentSchema = z.object({
  content_type: z.string().nullish(),
  parts: z.array(z.unknown()).nullish(),
  thoughts: z.array(ChatGptThoughtEntrySchema).nullish(),
  text: z.string().nullish(),
  language: z.string().nullish(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  domain: z.string().nullish(),
  result: z.string().nullish(),
  summary: z.string().nullish(),
  content: z.string().nullish(),
});

export type ChatGptContent = z.infer<typeof ChatGptContentSchema>;

export type ExtractedChatGptContent =
  | { readonly kind: "skip" }
  | { readonly kind: "thoughts"; readonly reasoning: string }
  | { readonly kind: "text"; readonly text: string };

const SKIPPED_CONTENT_TYPES = new Set([
  "reasoning_recap",
  "user_editable_context",
  "model_editable_context",
]);

function extractMediaPart(part: unknown): string | null {
  if (typeof part === "string") {
    const trimmed = part.trim();
    return trimmed === "" ? null : trimmed;
  }
  const parsed = ChatGptMediaPartSchema.safeParse(part);
  if (!parsed.success) return null;
  const { content_type: mediaType, text } = parsed.data;
  if (mediaType === "image_asset_pointer") return "[Image attachment]";
  const cleanedText = firstNonEmpty(text);
  if (cleanedText !== "") return cleanedText;
  if (typeof mediaType === "string" && mediaType.includes("audio")) {
    return "[Audio attachment]";
  }
  return "[Attachment]";
}

function joinStringParts(parts: readonly unknown[] | null | undefined): string {
  const chunks: string[] = [];
  for (const part of parts ?? []) {
    if (typeof part === "string" && part.trim() !== "") {
      chunks.push(part.trim());
    }
  }
  return chunks.join("\n");
}

function extractThoughtsText(content: ChatGptContent): string {
  const entries: string[] = [];
  for (const item of content.thoughts ?? []) {
    const summary = firstNonEmpty(item.summary);
    const body = firstNonEmpty(item.content);
    if (summary !== "" && body !== "") entries.push(`**${summary}**\n${body}`);
    else if (body !== "") entries.push(body);
    else if (summary !== "") entries.push(summary);
  }
  if (entries.length > 0) return entries.join("\n\n");
  return firstNonEmpty(joinStringParts(content.parts), content.content);
}

function extractTetherQuote(content: ChatGptContent): string {
  const header = [
    firstNonEmpty(content.title),
    firstNonEmpty(content.url, content.domain),
  ]
    .filter((item) => item !== "")
    .join(" — ");
  const body = firstNonEmpty(content.text);
  if (header !== "" && body !== "") return `> ${header}\n> ${body}`;
  return body === "" ? header : `> ${body}`;
}

function extractCodeText(content: ChatGptContent): string {
  const body = firstNonEmpty(content.text);
  if (body === "") return "";
  const rawLang = firstNonEmpty(content.language);
  const lang = rawLang === "unknown" ? "" : rawLang;
  return `\`\`\`${lang}\n${body}\n\`\`\``;
}

function extractTextByContentType(
  ctype: string,
  content: ChatGptContent,
): string {
  switch (ctype) {
    case "text":
      return joinStringParts(content.parts);
    case "multimodal_text":
      return (content.parts ?? [])
        .map((part) => extractMediaPart(part))
        .filter((item) => item !== null)
        .join("\n");
    case "code":
      return extractCodeText(content);
    case "execution_output":
      return firstNonEmpty(content.text);
    case "tether_quote":
      return extractTetherQuote(content);
    case "tether_browsing_display":
      return [
        firstNonEmpty(content.summary),
        firstNonEmpty(content.result),
        firstNonEmpty(content.text),
      ]
        .filter((item) => item !== "")
        .join("\n");
    default:
      return firstNonEmpty(joinStringParts(content.parts), content.text);
  }
}

function stripChatGptInternalTokens(raw: string): string {
  return raw
    .replaceAll(/\u{E200}[\s\S]*?\u{E201}/gu, "")
    .replaceAll(/[\u{E200}-\u{E20F}]/gu, "")
    .replaceAll(/[ \t]+\n/gu, "\n")
    .trim();
}

export function extractChatGptContent(
  content: ChatGptContent | null | undefined,
): ExtractedChatGptContent {
  if (content === null || content === undefined) return { kind: "skip" };
  const ctype = content.content_type ?? "text";
  if (SKIPPED_CONTENT_TYPES.has(ctype)) return { kind: "skip" };
  if (ctype === "thoughts") {
    const reasoning = stripChatGptInternalTokens(extractThoughtsText(content));
    return reasoning === ""
      ? { kind: "skip" }
      : { kind: "thoughts", reasoning };
  }
  const text = stripChatGptInternalTokens(
    extractTextByContentType(ctype, content),
  );
  return text === "" ? { kind: "skip" } : { kind: "text", text };
}
