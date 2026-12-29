type MdastNode = {
  readonly type: string;
  readonly value?: string;
  children?: MdastNode[];
};

const BLOCK_CONTAINERS = new Set(["root", "blockquote", "list", "listItem"]);
const PHRASING_CONTAINERS = new Set([
  "paragraph",
  "emphasis",
  "strong",
  "delete",
  "link",
]);

function splitTextNode(value: string): MdastNode[] {
  const parts = value.split(/\r?\n/u);
  const out: MdastNode[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const segment = parts[i];
    if (segment !== undefined && segment !== "") {
      out.push({ type: "text", value: segment });
    }
    if (i < parts.length - 1) {
      out.push({ type: "break" });
    }
  }
  return out;
}

function walkPhrasing(node: MdastNode): void {
  const { children } = node;
  if (!Array.isArray(children)) return;
  let changed = false;
  const nextChildren: MdastNode[] = [];
  for (const child of children) {
    if (
      child.type === "text" &&
      typeof child.value === "string" &&
      child.value.includes("\n")
    ) {
      changed = true;
      nextChildren.push(...splitTextNode(child.value));
      continue;
    }
    if (PHRASING_CONTAINERS.has(child.type)) {
      walkPhrasing(child);
    }
    nextChildren.push(child);
  }
  if (changed) {
    node.children = nextChildren;
  }
}

function walkBlocks(node: MdastNode): void {
  const { children } = node;
  if (!Array.isArray(children)) return;
  for (const child of children) {
    if (child.type === "paragraph") {
      walkPhrasing(child);
    } else if (BLOCK_CONTAINERS.has(child.type)) {
      walkBlocks(child);
    }
  }
}

export function remarkSoftBreaks(): (tree: MdastNode) => void {
  return (tree: MdastNode) => {
    walkBlocks(tree);
  };
}
