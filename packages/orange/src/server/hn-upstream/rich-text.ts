import { Parser } from "htmlparser2";
import type {
  RichTextBlock,
  RichTextInline,
} from "@shepherdjerred/orange/shared/types.ts";

function sanitizeUrl(rawHref: string | undefined): string | null {
  if (rawHref === undefined) return null;
  const trimmed = rawHref.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

type Frame =
  | { kind: "paragraph"; children: RichTextInline[] }
  | { kind: "italic"; children: RichTextInline[] }
  | { kind: "bold"; children: RichTextInline[] }
  | { kind: "link"; href: string; text: string }
  | { kind: "code"; text: string }
  | { kind: "pre"; text: string };

const BLOCKED_SUBTREE_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "noscript",
  "template",
]);

function trimOuterNewlines(value: string): string {
  return value.replaceAll(/^\n+|\n+$/gu, "");
}

function ensureParagraph(stack: Frame[]): {
  kind: "paragraph";
  children: RichTextInline[];
} {
  for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
    const frame = stack[idx];
    if (frame?.kind === "paragraph") return frame;
  }
  const para: Frame = { kind: "paragraph", children: [] };
  stack.push(para);
  return para;
}

function pushInline(stack: Frame[], node: RichTextInline): void {
  const top = stack.at(-1);
  if (
    top?.kind === "paragraph" ||
    top?.kind === "italic" ||
    top?.kind === "bold"
  ) {
    top.children.push(node);
    return;
  }
  if (top?.kind === "link" && node.type === "text") {
    top.text += node.value;
    return;
  }
  if ((top?.kind === "code" || top?.kind === "pre") && node.type === "text") {
    top.text += node.value;
    return;
  }
  ensureParagraph(stack).children.push(node);
}

function closeFrameIntoParent(
  stack: Frame[],
  blocks: RichTextBlock[],
  frame: Frame,
): void {
  if (frame.kind === "paragraph") {
    if (frame.children.length > 0) {
      blocks.push({ type: "paragraph", children: frame.children });
    }
    return;
  }
  if (frame.kind === "pre") {
    const trimmed = trimOuterNewlines(frame.text);
    if (trimmed.length > 0) blocks.push({ type: "pre", value: trimmed });
    return;
  }
  if (frame.kind === "italic" && frame.children.length > 0) {
    pushInline(stack, { type: "italic", children: frame.children });
    return;
  }
  if (frame.kind === "bold" && frame.children.length > 0) {
    pushInline(stack, { type: "bold", children: frame.children });
    return;
  }
  if (frame.kind === "code" && frame.text.length > 0) {
    pushInline(stack, { type: "code", value: frame.text });
    return;
  }
  if (frame.kind === "link") {
    const label = frame.text.length > 0 ? frame.text : frame.href;
    pushInline(stack, { type: "link", href: frame.href, label });
  }
}

function flushStack(stack: Frame[], blocks: RichTextBlock[]): void {
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame !== undefined) closeFrameIntoParent(stack, blocks, frame);
  }
}

function handleOpenAllowedTag(
  name: string,
  attrs: Record<string, string>,
  stack: Frame[],
  blocks: RichTextBlock[],
): void {
  if (name === "p") {
    flushStack(stack, blocks);
    stack.push({ kind: "paragraph", children: [] });
    return;
  }
  if (name === "pre") {
    flushStack(stack, blocks);
    stack.push({ kind: "pre", text: "" });
    return;
  }
  if (name === "code") {
    if (stack.at(-1)?.kind === "pre") return;
    ensureParagraph(stack);
    stack.push({ kind: "code", text: "" });
    return;
  }
  if (name === "i" || name === "em") {
    ensureParagraph(stack);
    stack.push({ kind: "italic", children: [] });
    return;
  }
  if (name === "b" || name === "strong") {
    ensureParagraph(stack);
    stack.push({ kind: "bold", children: [] });
    return;
  }
  if (name === "a") {
    const safeHref = sanitizeUrl(attrs["href"]);
    if (safeHref !== null) {
      ensureParagraph(stack);
      stack.push({ kind: "link", href: safeHref, text: "" });
    }
    return;
  }
  if (name === "br") {
    const top = stack.at(-1);
    if (top?.kind === "pre") top.text += "\n";
    else pushInline(stack, { type: "br" });
  }
}

const INLINE_CLOSE_KINDS: Readonly<Record<string, Frame["kind"]>> = {
  code: "code",
  i: "italic",
  em: "italic",
  b: "bold",
  strong: "bold",
  a: "link",
};

function handleCloseAllowedTag(
  name: string,
  stack: Frame[],
  blocks: RichTextBlock[],
): void {
  if (name === "pre") {
    const idx = stack.findLastIndex((f) => f.kind === "pre");
    if (idx !== -1) {
      const [frame] = stack.splice(idx, 1);
      if (frame !== undefined) closeFrameIntoParent(stack, blocks, frame);
    }
    return;
  }
  if (name === "p") {
    flushStack(stack, blocks);
    return;
  }
  const expectedKind = INLINE_CLOSE_KINDS[name];
  if (expectedKind !== undefined && stack.at(-1)?.kind === expectedKind) {
    const frame = stack.pop();
    if (frame !== undefined) closeFrameIntoParent(stack, blocks, frame);
  }
}

/**
 * Strictly parses Hacker News's limited HTML subset (`p`, `a`, `i`, `em`, `b`,
 * `strong`, `code`, `pre`, `br`) into typed blocks so the client renders pure
 * React nodes with zero `dangerouslySetInnerHTML` and zero mXSS surface.
 */
export function parseHnHtmlToBlocks(
  rawHtml: string | null | undefined,
): RichTextBlock[] {
  if (
    rawHtml === null ||
    rawHtml === undefined ||
    rawHtml.trim().length === 0
  ) {
    return [];
  }

  const blocks: RichTextBlock[] = [];
  const stack: Frame[] = [];
  let blockedDepth = 0;

  const parser = new Parser(
    {
      onopentag(rawName, attrs) {
        const name = rawName.toLowerCase();
        if (blockedDepth > 0 || BLOCKED_SUBTREE_TAGS.has(name)) {
          if (BLOCKED_SUBTREE_TAGS.has(name)) blockedDepth += 1;
          return;
        }
        handleOpenAllowedTag(name, attrs, stack, blocks);
      },
      ontext(data) {
        if (blockedDepth > 0 || data.length === 0) return;
        const top = stack.at(-1);
        if (
          top?.kind === "pre" ||
          top?.kind === "code" ||
          top?.kind === "link"
        ) {
          top.text += data;
          return;
        }
        pushInline(stack, { type: "text", value: data });
      },
      onclosetag(rawName) {
        const name = rawName.toLowerCase();
        if (blockedDepth > 0) {
          if (BLOCKED_SUBTREE_TAGS.has(name)) blockedDepth -= 1;
          return;
        }
        handleCloseAllowedTag(name, stack, blocks);
      },
    },
    { decodeEntities: true },
  );

  parser.write(rawHtml);
  parser.end();
  flushStack(stack, blocks);
  return blocks;
}
