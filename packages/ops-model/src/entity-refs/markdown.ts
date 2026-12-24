import { z } from "zod";
import {
  findEntityRefs,
  type EntityRef,
  type EntityRefMatch,
} from "@shepherdjerred/ops-model/entity-refs.ts";

/**
 * References in Markdown, over a syntax tree the caller has parsed (mdast, as
 * remark makes). This package needs no Markdown parser of its own.
 */
export type MarkdownNode = {
  type: string;
  value?: string | undefined;
  url?: string | undefined;
  children?: MarkdownNode[] | undefined;
  [key: string]: unknown;
};
const NodeSchema: z.ZodType<MarkdownNode> = z.lazy(() =>
  z.looseObject({
    type: z.string(),
    value: z.string().optional(),
    url: z.string().optional(),
    children: z.array(NodeSchema).optional(),
  }),
);

const SKIPPED = new Set(["link", "linkReference", "code", "inlineCode"]);
// Their children are blocks, which do not continue each other's sentences.
const CONTAINERS = new Set([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
  "footnoteDefinition",
]);

/** What a node reads as to the text after it. */
function plainText(node: MarkdownNode): string {
  if (node.type === "break") return "\n";
  if (node.type === "html") return "";
  const url = node.type === "link" ? (node.url ?? "") : "";
  if (url.startsWith("https://github.com/")) return url;
  return (
    node.value ??
    (node.children ?? []).map((child) => plainText(child)).join("")
  );
}

type Visit = {
  readonly text: (
    value: string,
    matches: readonly EntityRefMatch[],
  ) => MarkdownNode[];
  readonly link?: (url: string) => void;
};

/** Visits prose in order; returns the new node and the text up to its end. */
function walk(
  node: MarkdownNode,
  before: string,
  visit: Visit,
): { nodes: MarkdownNode[]; after: string } {
  if (node.type === "text" && node.value !== undefined) {
    return {
      nodes: visit.text(node.value, findEntityRefs(node.value, { before })),
      after: (before + node.value).slice(-200),
    };
  }
  if (node.type === "link" && node.url !== undefined) visit.link?.(node.url);
  if (node.children === undefined || SKIPPED.has(node.type)) {
    return {
      nodes: [node],
      after: (before + plainText(node)).slice(-200),
    };
  }
  let after = before;
  const children = node.children.flatMap((child) => {
    const walked = walk(child, CONTAINERS.has(node.type) ? "" : after, visit);
    after = walked.after;
    return walked.nodes;
  });
  return { nodes: [{ ...node, children }], after };
}

/**
 * Rewrites the prose of a Markdown tree. `replace` gets each text node outside
 * code and links, with the references found in it, and returns what to put
 * there.
 */
export function replaceMarkdownText(
  tree: unknown,
  replace: Visit["text"],
): MarkdownNode {
  const root = NodeSchema.parse(tree);
  return walk(root, "", { text: replace }).nodes[0] ?? root;
}

/**
 * The references a Markdown tree makes, in order: in its prose, and with
 * `urls` also through links to our own pull requests, issues and threads.
 */
export function findMarkdownEntityRefs(
  tree: unknown,
  { urls = false }: { readonly urls?: boolean } = {},
): EntityRef[] {
  const refs: EntityRef[] = [];
  walk(NodeSchema.parse(tree), "", {
    text: (value, matches) => {
      refs.push(...matches.map(({ ref }) => ref));
      return [{ type: "text", value }];
    },
    link: (url) => {
      if (!urls || !url.startsWith("https://")) return;
      const [match] = findEntityRefs(url, { urls });
      // Only the address itself counts, not text after a space in it.
      if (match?.start === 0) refs.push(match.ref);
    },
  });
  return refs;
}
