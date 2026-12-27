import type { RichTextBlock, RichTextInline } from "./types.ts";

function inlineToPlain(nodes: readonly RichTextInline[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return node.value;
        case "italic":
          return `*${inlineToPlain(node.children)}*`;
        case "bold":
          return inlineToPlain(node.children);
        case "code":
          return node.value;
        case "link":
          return node.href;
        case "br":
          return "\n";
        default:
          return "";
      }
    })
    .join("");
}

/** Converts parsed HN comment blocks back into editable HN plain-text markup. */
export function richTextToPlain(blocks: readonly RichTextBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type === "paragraph") {
        return inlineToPlain(block.children);
      }
      return block.value
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n");
    })
    .join("\n\n");
}
