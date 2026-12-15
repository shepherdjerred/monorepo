/**
 * Check if a line looks like an example/code block rather than documentation
 */
function isExampleLine(line: string): boolean {
  return (
    /^-{3,}/.test(line) ||
    /^BEGIN .*(?:KEY|CERTIFICATE)/.test(line) ||
    /^END .*(?:KEY|CERTIFICATE)/.test(line) ||
    (line.startsWith("-") && (line.includes(":") || /^-\s+\|/.test(line))) ||
    /^\w+:$/.test(line) ||
    /^[\w-]+:\s*$/.test(line) ||
    /^[\w.-]+:\s*\|/.test(line) || // YAML multiline indicator (e.g., "policy.csv: |")
    line.startsWith("|") ||
    line.includes("$ARGOCD_") ||
    line.includes("$KUBE_") ||
    /^\s{2,}/.test(line) ||
    /^echo\s+/.test(line) ||
    /^[pg],\s*/.test(line) // Policy rules like "p, role:..." or "g, subject, ..."
  );
}

/**
 * Check if a line looks like normal prose (sentence case, punctuation)
 */
function looksLikeProse(line: string): boolean {
  return (
    /^[A-Z][\w\s]+[.!?]$/.test(line) ||
    /^[A-Z][\w\s,'"-]+(?::\s*)?$/.test(line) ||
    line.startsWith("Ref:") ||
    line.startsWith("See:") ||
    line.startsWith("http://") ||
    line.startsWith("https://")
  );
}

/**
 * Strip YAML comment markers from a single line
 */
function stripCommentMarkers(line: string): string {
  let result = line.replace(/^#+\s*/, "");
  result = result.replace(/^--\s*/, "");
  result = result.replace(/^##\s*/, "");
  return result.trim();
}

/**
 * Clean up YAML comment text for use in JSDoc
 */
export function cleanYAMLComment(comment: string): string {
  const lines = comment.split("\n").map((line) => stripCommentMarkers(line));

  // Filter and clean lines
  const cleaned: string[] = [];
  let inCodeBlock = false;

  for (const currentLine of lines) {
    if (currentLine.length === 0) {
      inCodeBlock = false;
      continue;
    }

    if (currentLine.startsWith("@default")) {
      continue;
    }

    if (isExampleLine(currentLine)) {
      inCodeBlock = true;
      continue;
    }

    if (inCodeBlock && !looksLikeProse(currentLine)) {
      continue;
    }
    inCodeBlock = false;

    cleaned.push(currentLine);
  }

  return cleaned.join("\n").trim();
}

type PendingComment = { text: string; indent: number };
type IndentEntry = { indent: number; key: string };

function popIndentStack(indentStack: IndentEntry[], indent: number): void {
  while (indentStack.length > 0) {
    const lastIndent = indentStack.at(-1);
    if (!lastIndent || lastIndent.indent < indent) {
      break;
    }
    indentStack.pop();
  }
}

function recordKeyComment(params: {
  currentLine: string;
  key: string;
  indent: number;
  indentStack: IndentEntry[];
  pendingComments: PendingComment[];
  comments: Map<string, string>;
}): void {
  const { currentLine, key, indent, indentStack, pendingComments, comments } =
    params;
  popIndentStack(indentStack, indent);

  const keyPath =
    indentStack.length > 0
      ? `${indentStack.map((s) => s.key).join(".")}.${key}`
      : key;

  const inlineCommentMatch = /#\s*(\S.*)$/.exec(currentLine);
  if (inlineCommentMatch?.[1] != null && inlineCommentMatch[1] !== "") {
    pendingComments.push({ text: inlineCommentMatch[1].trim(), indent });
  }

  // Filter pending comments to only those at the same or shallower indent level as this key
  // This prevents comments from deeper nested properties being associated with a shallower property
  const relevantComments = pendingComments.filter((c) => c.indent <= indent);
  if (relevantComments.length > 0) {
    const commentText = cleanYAMLComment(
      relevantComments.map((c) => c.text).join("\n"),
    );
    if (commentText) {
      comments.set(keyPath, commentText);
    }
  }

  indentStack.push({ indent, key });
}

/**
 * Parse YAML comments and associate them with keys
 * Exported for testing purposes
 */
export function parseYAMLComments(yamlContent: string): Map<string, string> {
  const lines = yamlContent.split("\n");
  const comments = new Map<string, string>();
  let pendingComments: PendingComment[] = [];
  const indentStack: IndentEntry[] = [];

  for (const currentLine of lines) {
    const trimmed = currentLine.trim();
    if (!trimmed) {
      // Empty lines allow comments separated by blank lines to still be associated
      continue;
    }

    if (trimmed.startsWith("#")) {
      const comment = trimmed.slice(1).trim();
      if (comment) {
        const commentIndent = currentLine.search(/\S/);
        pendingComments.push({ text: comment, indent: commentIndent });
      }
      continue;
    }

    const keyMatch = /^(\s*)([\w-]+)\s*:/.exec(currentLine);
    if (!keyMatch) {
      // Non-comment, non-key line (e.g. list items) clears pending comments
      pendingComments = [];
      continue;
    }

    const key = keyMatch[2];
    if (key === "" || key == null) {
      continue;
    }

    recordKeyComment({
      currentLine,
      key,
      indent: keyMatch[1]?.length ?? 0,
      indentStack,
      pendingComments,
      comments,
    });
    pendingComments = [];
  }

  return comments;
}
