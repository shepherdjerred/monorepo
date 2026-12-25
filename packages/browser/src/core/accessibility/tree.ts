import type { AccessibilityNode } from "#contract/accessibility-schemas.ts";
import type { AccessibilityRefs, ElementAddress } from "#core/types.ts";
import type { FrameSummary } from "./cdp.ts";

/** Fixed width, so a snapshot never shows how long a secret is. */
export const MASKED_VALUE = "••••••••";

export type AxNode = {
  readonly nodeId: string;
  readonly ignored: boolean;
  readonly role?: { readonly value?: unknown };
  readonly name?: { readonly value?: unknown };
  readonly value?: { readonly value?: unknown };
  readonly properties?: readonly {
    readonly name: string;
    readonly value: { readonly value?: unknown };
  }[];
  readonly childIds?: readonly string[];
  readonly parentId?: string;
  readonly backendDOMNodeId?: number;
};

export type ElementFacts = {
  readonly tag: string;
  readonly sensitive: boolean;
};

export type FrameTree = {
  readonly frame: FrameSummary;
  readonly nodes: readonly AxNode[];
};

export type UnnumberedNode = Omit<AccessibilityNode, "ref"> & {
  readonly address: ElementAddress | null;
  /** What the scanner reads: the text before anything is masked. */
  readonly scanText: string;
};

function text(value: { readonly value?: unknown } | undefined): string {
  const raw = value?.value;
  if (typeof raw === "string") return raw;
  return typeof raw === "number" || typeof raw === "boolean" ? String(raw) : "";
}

/** Chrome's own structural nodes, which carry nothing a reader can use. */
function isSkipped(node: AxNode): boolean {
  const role = text(node.role);
  return (
    node.ignored ||
    role === "none" ||
    role === "generic" ||
    role === "InlineTextBox" ||
    (role === "StaticText" && text(node.name) === "")
  );
}

function property(node: AxNode, name: string): string {
  return text(node.properties?.find((item) => item.name === name)?.value);
}

function nodeStates(
  node: AxNode,
): Pick<AccessibilityNode, "disabled" | "focused" | "checked" | "hidden"> {
  const checked = property(node, "checked");
  return {
    ...(property(node, "disabled") === "true" ? { disabled: true } : {}),
    ...(property(node, "focused") === "true" ? { focused: true } : {}),
    ...(checked === "true" || checked === "false" || checked === "mixed"
      ? { checked }
      : {}),
    ...(property(node, "hidden") === "true" ? { hidden: true } : {}),
  };
}

type Walk = {
  readonly frames: ReadonlyMap<string, FrameTree>;
  readonly byFrame: ReadonlyMap<string, ReadonlyMap<string, AxNode>>;
  readonly childFrames: ReadonlyMap<number, FrameTree>;
  readonly facts: ReadonlyMap<number, ElementFacts>;
  readonly maxDepth: number;
  readonly out: UnnumberedNode[];
};

function describe(
  walk: Walk,
  node: AxNode,
  frame: FrameSummary,
  position: { readonly depth: number; readonly insideSecret: boolean },
): UnnumberedNode {
  const backendNodeId = node.backendDOMNodeId;
  const known =
    backendNodeId === undefined ? undefined : walk.facts.get(backendNodeId);
  const role = text(node.role);
  const value = text(node.value);
  const name = text(node.name);
  // Without the element's facts nobody can say the field is not a password.
  const secret = known === undefined || known.sensitive;
  const child =
    backendNodeId === undefined
      ? undefined
      : walk.childFrames.get(backendNodeId);
  return {
    role,
    name: role === "StaticText" && position.insideSecret ? MASKED_VALUE : name,
    depth: position.depth,
    ...(value === "" ? {} : { value: secret ? MASKED_VALUE : value }),
    ...(known === undefined || known.tag === "" ? {} : { tag: known.tag }),
    ...nodeStates(node),
    frameUrl: frame.url,
    ...(child === undefined ? {} : { childFrameUrl: child.frame.url }),
    address:
      backendNodeId === undefined
        ? null
        : { backendNodeId, frameId: frame.frameId },
    scanText: [name, value].filter((part) => part !== "").join(" "),
  };
}

function visit(
  walk: Walk,
  nodeId: string,
  frame: FrameSummary,
  position: { readonly depth: number; readonly insideSecret: boolean },
): void {
  const nodes = walk.byFrame.get(frame.frameId);
  const node = nodes?.get(nodeId);
  if (node === undefined || position.depth > walk.maxDepth) return;
  if (!isSkipped(node)) walk.out.push(describe(walk, node, frame, position));

  const backendNodeId = node.backendDOMNodeId;
  const below = {
    depth: position.depth + 1,
    insideSecret:
      position.insideSecret ||
      (backendNodeId !== undefined &&
        walk.facts.get(backendNodeId)?.sensitive === true),
  };
  for (const childId of node.childIds ?? []) {
    visit(walk, childId, frame, below);
  }
  const child =
    backendNodeId === undefined
      ? undefined
      : walk.childFrames.get(backendNodeId);
  if (child === undefined) return;
  // A framed document's root adds no level: its content sits under the iframe.
  for (const root of child.nodes.filter((n) => n.parentId === undefined)) {
    for (const childId of root.childIds ?? []) {
      visit(walk, childId, child.frame, below);
    }
  }
}

/**
 * Flattens the page's accessibility trees in document order. `depth` counts
 * every level of Chrome's tree, including levels that are not listed, so a
 * parent and child are always exactly one apart. A `scope` restarts at 0.
 */
export function flattenTrees(options: {
  readonly frames: readonly FrameTree[];
  readonly facts: ReadonlyMap<number, ElementFacts>;
  readonly scope: ElementAddress | null;
  readonly maxDepth?: number | undefined;
}): UnnumberedNode[] {
  const { frames, scope } = options;
  const walk: Walk = {
    frames: new Map(frames.map((item) => [item.frame.frameId, item])),
    byFrame: new Map(
      frames.map((item) => [
        item.frame.frameId,
        new Map(item.nodes.map((node) => [node.nodeId, node])),
      ]),
    ),
    childFrames: new Map(
      frames.flatMap((item) =>
        item.frame.owner === null
          ? []
          : [[item.frame.owner.backendNodeId, item] as const],
      ),
    ),
    facts: options.facts,
    maxDepth: options.maxDepth ?? Number.POSITIVE_INFINITY,
    out: [],
  };
  const start = { depth: 0, insideSecret: false };
  if (scope === null) {
    const main = frames.find((item) => item.frame.owner === null);
    if (main === undefined) return [];
    for (const root of main.nodes.filter((n) => n.parentId === undefined)) {
      visit(walk, root.nodeId, main.frame, start);
    }
    return walk.out;
  }
  const holder = walk.frames.get(scope.frameId);
  const node = holder?.nodes.find(
    (item) => item.backendDOMNodeId === scope.backendNodeId,
  );
  // An element Chrome leaves out of the tree gives an empty scope, never the
  // whole page.
  if (holder === undefined || node === undefined) return [];
  visit(walk, node.nodeId, holder.frame, start);
  return walk.out;
}

/** Numbers nodes and publishes their refs as the only ones that resolve. */
export function assignRefs(
  refs: AccessibilityRefs,
  nodes: readonly UnnumberedNode[],
): AccessibilityNode[] {
  const current = new Map<string, ElementAddress>();
  const numbered = nodes.map(({ address, scanText: _scanText, ...node }) => {
    let ref =
      address === null ? undefined : refs.assigned.get(address.backendNodeId);
    if (ref === undefined) {
      ref = `e${String(refs.nextRef)}`;
      refs.nextRef += 1;
      if (address !== null) refs.assigned.set(address.backendNodeId, ref);
    }
    if (address !== null) current.set(ref, address);
    return { ref, ...node };
  });
  refs.current = current;
  return numbered;
}
