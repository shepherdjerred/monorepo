import {
  entityRefPage,
  replaceMarkdownText,
  type EntityRefMatch,
  type MarkdownNode,
} from "@shepherdjerred/ops-model/entity-refs.ts";

function expandEntityLinks(
  text: string,
  matches: readonly EntityRefMatch[],
): MarkdownNode[] {
  if (matches.length === 0) return [{ type: "text", value: text }];
  const result: MarkdownNode[] = [];
  let cursor = 0;
  for (const { ref, start, end } of matches) {
    const page = entityRefPage(ref);
    if (!page.showsItem) continue;
    if (start > cursor) {
      result.push({ type: "text", value: text.slice(cursor, start) });
    }
    result.push({
      type: "link",
      url: page.url,
      children: [{ type: "text", value: text.slice(start, end) }],
    });
    cursor = end;
  }
  if (cursor < text.length) {
    result.push({ type: "text", value: text.slice(cursor) });
  }
  return result;
}

/**
 * Remark plugin that turns ops-model entity references (`AI-N`, `SJ-N`, `FM-N`,
 * `INC-N`, `SEC-N`, `PR #N`) in comment prose into canonical links while
 * leaving inline code, code blocks, and existing links untouched.
 */
export function remarkEntityLinks() {
  return (tree: unknown): MarkdownNode =>
    replaceMarkdownText(tree, expandEntityLinks);
}
