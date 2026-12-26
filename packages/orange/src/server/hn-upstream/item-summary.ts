import type {
  RichTextBlock,
  RichTextInline,
} from "@shepherdjerred/orange/shared/types.ts";
import type { UpstreamItemSummary, UpstreamSearchHit } from "./types.ts";

const EXCERPT_LENGTH = 200;

function inlineText(node: RichTextInline): string {
  switch (node.type) {
    case "text":
    case "code":
      return node.value;
    case "link":
      return node.label;
    case "br":
      return " ";
    case "italic":
    case "bold":
      return node.children.map((child) => inlineText(child)).join("");
  }
}

function excerptOf(blocks: readonly RichTextBlock[]): string {
  const text = blocks
    .map((block) =>
      block.type === "pre"
        ? block.value
        : block.children.map((child) => inlineText(child)).join(""),
    )
    .join(" ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return text.length > EXCERPT_LENGTH
    ? `${text.slice(0, EXCERPT_LENGTH).trimEnd()}…`
    : text;
}

export function summarizeHit(
  hit: UpstreamSearchHit,
): UpstreamItemSummary | null {
  const isComment = hit.kind === "comment";
  const title = isComment ? hit.storyTitle : hit.title;
  if (title === null || title.length === 0) return null;
  return {
    id: hit.id,
    title,
    url: isComment ? null : hit.url,
    by: hit.by,
    excerpt: isComment ? excerptOf(hit.commentBlocks) : null,
    storyId: isComment ? hit.storyId : null,
  };
}
