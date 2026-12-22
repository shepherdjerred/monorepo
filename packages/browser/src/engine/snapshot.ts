import type { SnapshotNode } from "#contract/schemas.ts";

const INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "treeitem",
  "heading",
  "dialog",
  "alertdialog",
  "iframe",
]);

const ARIA_HEADER_RE = /^(\s*)-\s+([a-z][\w-]*)/iu;
const REF_RE = /\[ref=(\w+)\]/iu;

export type ParsedSnapshot = {
  readonly nodes: readonly SnapshotNode[];
  readonly compactText: string;
};

function extractQuotedName(afterRole: string): {
  readonly name: string | undefined;
  readonly rest: string;
} {
  const trimmed = afterRole.trimStart();
  if (!trimmed.startsWith('"')) {
    return { name: undefined, rest: afterRole };
  }
  let idx = 1;
  let value = "";
  while (idx < trimmed.length) {
    const ch = trimmed[idx];
    if (ch === "\\" && idx + 1 < trimmed.length) {
      value += trimmed[idx + 1] ?? "";
      idx += 2;
      continue;
    }
    if (ch === '"') {
      return { name: value, rest: trimmed.slice(idx + 1) };
    }
    value += ch ?? "";
    idx += 1;
  }
  return { name: undefined, rest: afterRole };
}

function parseCheckboxState(rest: string): boolean | undefined {
  if (/\[checked\]/iu.test(rest)) return true;
  if (/\[checked=false\]/iu.test(rest)) return false;
  return undefined;
}

function formatInteractiveLine(node: SnapshotNode): string {
  const namePart = node.name === undefined ? "" : ` "${node.name}"`;
  const states: string[] = [];
  if (node.disabled === true) states.push("[disabled]");
  if (node.checked === true) states.push("[checked]");
  if (node.checked === false) states.push("[unchecked]");
  const suffix = states.length > 0 ? ` ${states.join(" ")}` : "";
  return `${node.ref} ${node.role}${namePart}${suffix}`;
}

function handleMetadataLine(
  rawLine: string,
  nodes: SnapshotNode[],
  interactive: boolean,
  compactLines: string[],
): boolean {
  const trimmed = rawLine.trimStart();
  if (!trimmed.startsWith("- /")) return false;
  if (trimmed.toLowerCase().startsWith("- /url:") && nodes.length > 0) {
    const urlValue = trimmed.slice("- /url:".length).trim();
    const prev = nodes.at(-1);
    if (prev !== undefined && urlValue.length > 0) {
      nodes[nodes.length - 1] = { ...prev, url: urlValue };
    }
  }
  if (!interactive) {
    compactLines.push(rawLine);
  }
  return true;
}

function parseAriaNodeLine(rawLine: string): {
  readonly node: SnapshotNode | null;
  readonly interactive: boolean;
} {
  const header = ARIA_HEADER_RE.exec(rawLine);
  if (header === null) return { node: null, interactive: false };

  const indent = header[1] ?? "";
  const role = (header[2] ?? "").toLowerCase();
  const afterRole = rawLine.slice(header[0].length);
  const { name, rest } = extractQuotedName(afterRole);
  const ref = REF_RE.exec(rest)?.[1];
  const interactive = INTERACTIVE_ROLES.has(role);
  if (ref === undefined) return { node: null, interactive };

  const disabled = /\[disabled\]/iu.test(rest) ? true : undefined;
  const checked = parseCheckboxState(rest);
  return {
    interactive,
    node: {
      ref,
      role,
      ...(name === undefined ? {} : { name }),
      depth: Math.floor(indent.length / 2),
      ...(disabled === undefined ? {} : { disabled }),
      ...(checked === undefined ? {} : { checked }),
    },
  };
}

/**
 * Parses Playwright's native `ariaSnapshot({ mode: "ai" })` YAML output into
 * structured nodes plus a token-efficient text representation.
 */
export function parseAiAriaSnapshot(
  rawAriaYaml: string,
  options: { readonly interactive: boolean },
): ParsedSnapshot {
  const lines = rawAriaYaml.split(/\r?\n/u);
  const nodes: SnapshotNode[] = [];
  const compactLines: string[] = [];

  for (const rawLine of lines) {
    if (rawLine.trim().length === 0) continue;
    if (handleMetadataLine(rawLine, nodes, options.interactive, compactLines)) {
      continue;
    }

    const { node, interactive } = parseAriaNodeLine(rawLine);
    const keepNode = node !== null && (!options.interactive || interactive);
    if (keepNode) {
      nodes.push(node);
    }

    if (!options.interactive) {
      compactLines.push(rawLine);
    } else if (keepNode) {
      compactLines.push(formatInteractiveLine(node));
    }
  }

  return {
    nodes,
    compactText: compactLines.join("\n"),
  };
}

/**
 * Computes a compact incremental diff between the previous snapshot text and
 * the current snapshot text to save tokens across multi-step agent loops.
 */
export function computeSnapshotDiff(
  previousText: string | undefined,
  currentText: string,
): { readonly text: string; readonly isDiff: boolean } {
  if (previousText === undefined) {
    return { text: currentText, isDiff: false };
  }
  if (previousText === currentText) {
    return { text: "(no changes since previous snapshot)", isDiff: true };
  }
  const prevLines = previousText.split("\n");
  const currLines = currentText.split("\n");
  const prevCounts = new Map<string, number>();
  for (const line of prevLines) {
    prevCounts.set(line, (prevCounts.get(line) ?? 0) + 1);
  }
  const currCounts = new Map<string, number>();
  for (const line of currLines) {
    currCounts.set(line, (currCounts.get(line) ?? 0) + 1);
  }

  const diffLines: string[] = [];
  for (const line of prevLines) {
    const remaining = currCounts.get(line) ?? 0;
    if (remaining > 0) {
      currCounts.set(line, remaining - 1);
    } else {
      diffLines.push(`- ${line}`);
    }
  }
  for (const line of currLines) {
    const remaining = prevCounts.get(line) ?? 0;
    if (remaining > 0) {
      prevCounts.set(line, remaining - 1);
    } else {
      diffLines.push(`+ ${line}`);
    }
  }

  const diffText = diffLines.join("\n");
  if (diffText.length >= currentText.length) {
    return { text: currentText, isDiff: false };
  }
  return { text: diffText, isDiff: true };
}

export function truncateSnapshotText(
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const kept = text.slice(0, maxChars);
  return {
    text: `${kept}\n... [truncated ${String(text.length - maxChars)} chars; pass --selector or --depth to narrow]`,
    truncated: true,
  };
}
