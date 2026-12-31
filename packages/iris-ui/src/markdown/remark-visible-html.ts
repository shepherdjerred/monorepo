type MdastNode = {
  type: string;
  value?: string;
  children?: MdastNode[];
};

/** Formatting tags: dropping the tag keeps every word. */
const FORMATTING_TAG =
  /<\/?(?:[abipsu]|blockquote|center|code|dd|del|details|div|dl|dt|em|h[1-6]|hr|ins|kbd|li|mark|ol|pre|section|small|span|strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|tr|ul)(?:\s[^<>]*)?\/?>/giu;
const COMMENT = /<!--[\s\S]*?-->/gu;
const LINE_BREAK = /<br\s*\/?>/giu;

function visibleNodes(value: string): MdastNode[] {
  const segments = value.replaceAll(COMMENT, "").split(LINE_BREAK);
  const nodes: MdastNode[] = [];
  for (const [index, segment] of segments.entries()) {
    if (index > 0) nodes.push({ type: "break" });
    const text = segment.replaceAll(FORMATTING_TAG, "");
    if (text !== "") nodes.push({ type: "text", value: text });
  }
  return nodes;
}

function showHtml(node: MdastNode): void {
  if (node.children === undefined) return;
  const inline =
    node.type !== "root" &&
    node.type !== "blockquote" &&
    node.type !== "listItem";
  node.children = node.children.flatMap((child) => {
    if (child.type !== "html") {
      showHtml(child);
      return [child];
    }
    const nodes = visibleNodes(child.value ?? "");
    if (inline) return nodes;
    const hasText = nodes.some((item) => (item.value ?? "").trim() !== "");
    return hasText ? [{ type: "paragraph", children: nodes }] : [];
  });
}

/**
 * Show unknown HTML as plain text. `skipHtml` would drop it together with its
 * words. The result is text nodes only, so nothing is ever run as HTML.
 */
export function remarkVisibleHtml(): (tree: MdastNode) => void {
  return showHtml;
}
