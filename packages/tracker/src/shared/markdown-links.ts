import {
  entityRefPage,
  findEntityRefs,
} from "@shepherdjerred/ops-model/entity-refs.ts";
import { z } from "zod";

type MarkdownNode = {
  type: string;
  value?: string | undefined;
  children?: MarkdownNode[] | undefined;
  [key: string]: unknown;
};
const NodeSchema: z.ZodType<MarkdownNode> = z.lazy(() =>
  z.looseObject({
    type: z.string(),
    value: z.string().optional(),
    children: z.array(NodeSchema).optional(),
  }),
);

/** Text split around its references; Tracker's own open in place. */
function linkText(value: string): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let end = 0;
  const pushText = (until: number) => {
    if (until > end)
      nodes.push({ type: "text", value: value.slice(end, until) });
  };
  for (const match of findEntityRefs(value)) {
    pushText(match.start);
    const page = entityRefPage(match.ref);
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

function linkIdentifiers(node: MarkdownNode): MarkdownNode {
  if (
    node.children === undefined ||
    ["link", "linkReference", "code", "inlineCode"].includes(node.type)
  )
    return node;
  return {
    ...node,
    children: node.children.flatMap((child) =>
      child.type === "text" && child.value !== undefined
        ? linkText(child.value)
        : [linkIdentifiers(child)],
    ),
  };
}
const transform = (tree: unknown) => linkIdentifiers(NodeSchema.parse(tree));
export function issueLinks() {
  return transform;
}
