import {
  entityRefPage,
  type EntityRefMatch,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import {
  replaceMarkdownText,
  type MarkdownNode,
} from "@shepherdjerred/ops-model/entity-refs-markdown.ts";

/** Text split around its references; Tracker's own open in place. */
function linkText(
  value: string,
  matches: readonly EntityRefMatch[],
): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let end = 0;
  const pushText = (until: number) => {
    if (until > end)
      nodes.push({ type: "text", value: value.slice(end, until) });
  };
  for (const match of matches) {
    const page = entityRefPage(match.ref);
    if (!page.showsItem) continue;
    pushText(match.start);
    nodes.push({
      type: "link",
      url: page.app === "tracker" ? page.path : page.url,
      children: [{ type: "text", value: value.slice(match.start, match.end) }],
    });
    end = match.end;
  }
  pushText(value.length);
  return nodes;
}

const transform = (tree: unknown) => replaceMarkdownText(tree, linkText);
export function issueLinks() {
  return transform;
}
