/**
 * Remark plugin transforming both GitHub-style alert blockquotes
 * (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) and
 * `remark-directive` container blocks (`:::note`, `:::tip`, `:::important`,
 * `:::warning`, `:::caution`, `:::danger`) into `<aside class="ar-callout">`.
 *
 * Preserves original AST `position` metadata so live-update delta flashing
 * continues to highlight edited callouts accurately.
 */

export const CALLOUT_KINDS = [
  "note",
  "tip",
  "important",
  "warning",
  "caution",
] as const;

export type CalloutKind = (typeof CALLOUT_KINDS)[number];

const CALLOUT_LABELS: Readonly<Record<CalloutKind, string>> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

const DIRECTIVE_ALIASES: Readonly<Record<string, CalloutKind>> = {
  note: "note",
  info: "note",
  tip: "tip",
  important: "important",
  warning: "warning",
  caution: "caution",
  danger: "caution",
};

const GITHUB_ALERT_RE =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+([^\t \r\n][^\r\n]*))?(?:\r?\n([\s\S]*))?$/iu;

type MdastNode = {
  type: string;
  name?: string;
  value?: string;
  children?: MdastNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, unknown>;
    directiveLabel?: boolean;
  };
  position?: unknown;
};

function extractPlainText(node: MdastNode): string {
  if (typeof node.value === "string") return node.value;
  if (!Array.isArray(node.children)) return "";
  return node.children.map((child) => extractPlainText(child)).join("");
}

function asCalloutKind(raw: string): CalloutKind | null {
  return DIRECTIVE_ALIASES[raw.toLowerCase()] ?? null;
}

function applyCalloutData(
  node: MdastNode,
  kind: CalloutKind,
  title: string,
): void {
  node.data ??= {};
  node.data.hName = "aside";
  node.data.hProperties = {
    className: "ar-callout",
    "data-callout": kind,
    "data-callout-title": title,
  };
}

function firstAlertTextNode(node: MdastNode): {
  children: MdastNode[];
  firstParagraph: MdastNode;
  paragraphChildren: MdastNode[];
  firstInline: MdastNode & { value: string };
} | null {
  const children = node.children;
  if (!Array.isArray(children) || children.length === 0) return null;
  const firstParagraph = children[0];
  if (firstParagraph?.type !== "paragraph") return null;
  const paragraphChildren = firstParagraph.children;
  if (!Array.isArray(paragraphChildren) || paragraphChildren.length === 0)
    return null;
  const firstInline = paragraphChildren[0];
  if (firstInline?.type !== "text" || typeof firstInline.value !== "string") {
    return null;
  }
  return {
    children,
    firstParagraph,
    paragraphChildren,
    firstInline: Object.assign(firstInline, { value: firstInline.value }),
  };
}

function stripAlertMarker(
  children: MdastNode[],
  paragraphChildren: MdastNode[],
  firstInline: { value: string },
  remainder: string,
): void {
  if (remainder === "") {
    paragraphChildren.shift();
    if (paragraphChildren[0]?.type === "break") {
      paragraphChildren.shift();
    }
    if (paragraphChildren.length === 0) {
      children.shift();
    }
  } else {
    firstInline.value = remainder;
  }
}

function transformGitHubAlert(node: MdastNode): boolean {
  const parts = firstAlertTextNode(node);
  if (parts === null) return false;
  const match = GITHUB_ALERT_RE.exec(parts.firstInline.value);
  const rawKind = match?.[1];
  const kind = rawKind === undefined ? null : asCalloutKind(rawKind);
  if (match === null || kind === null) return false;

  stripAlertMarker(
    parts.children,
    parts.paragraphChildren,
    parts.firstInline,
    match[3] ?? "",
  );
  const customTitle = match[2]?.trim() ?? "";
  applyCalloutData(
    node,
    kind,
    customTitle === "" ? CALLOUT_LABELS[kind] : customTitle,
  );
  return true;
}

function transformDirective(node: MdastNode): boolean {
  if (typeof node.name !== "string") return false;
  const kind = asCalloutKind(node.name);
  if (kind === null) return false;

  let title = CALLOUT_LABELS[kind];
  const children = node.children;
  if (Array.isArray(children) && children[0]?.data?.directiveLabel === true) {
    const labelNode = children.shift();
    if (labelNode !== undefined) {
      const extracted = extractPlainText(labelNode).trim();
      if (extracted !== "") title = extracted;
    }
  }

  applyCalloutData(node, kind, title);
  return true;
}

function walk(node: MdastNode): void {
  if (node.type === "blockquote") {
    transformGitHubAlert(node);
  } else if (node.type === "containerDirective") {
    transformDirective(node);
  }
  if (!Array.isArray(node.children)) return;
  for (const child of node.children) {
    walk(child);
  }
}

/** Remark plugin factory compatible with `react-markdown`'s `remarkPlugins`. */
export function remarkAdmonitions(): (tree: MdastNode) => void {
  return (tree: MdastNode) => {
    walk(tree);
  };
}
