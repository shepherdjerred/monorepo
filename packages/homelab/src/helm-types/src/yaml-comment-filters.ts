/**
 * Helper: Check if a line looks like a YAML key (e.g., "key: value" or "key:")
 * Exported for testing purposes
 */
export function isYAMLKey(line: string): boolean {
  return /^[\w.-]+:\s*(?:\||$)/.test(line);
}

/**
 * Helper: Check if a line is part of a commented YAML block
 */
function isPartOfYAMLBlock(line: string, trimmed: string): boolean {
  return (
    line.startsWith(" ") ||
    line.startsWith("\t") ||
    trimmed.startsWith("-") ||
    trimmed.startsWith("#")
  );
}

/**
 * Helper: Check if this is a section header followed by a YAML key
 */
function isSectionHeaderForCommentedBlock(
  nextLine: string | undefined,
): boolean {
  if (nextLine === "" || nextLine == null) {
    return false;
  }
  const nextTrimmed = nextLine.trim();
  return /^[\w.-]+:\s*(?:\||$)/.test(nextTrimmed);
}

/**
 * Filter out commented-out YAML blocks from the START of a comment string
 * The YAML AST gives us ALL comments, including commented-out config sections
 * We only remove these if they appear BEFORE the real documentation starts
 */
export function filterCommentedOutYAML(comment: string): string {
  const lines = comment.split("\n");
  let startIndex = 0;
  let inCommentedBlock = false;

  // First pass: find where real documentation starts
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // Blank line ends any commented block
    if (trimmed === "") {
      inCommentedBlock = false;
      continue;
    }

    // Check if this looks like a commented-out YAML key
    if (isYAMLKey(trimmed)) {
      inCommentedBlock = true;
      continue;
    }

    // If we're in a commented block, stay in it while lines look like YAML
    if (inCommentedBlock) {
      if (isPartOfYAMLBlock(line, trimmed)) {
        continue;
      }
      startIndex = i;
      break;
    }

    // Skip section headers immediately preceding a commented-out YAML key
    if (isSectionHeaderForCommentedBlock(lines[i + 1])) {
      continue;
    }

    startIndex = i;
    break;
  }

  // Return everything from where real documentation starts
  return lines
    .slice(startIndex)
    .map((l) => l.trim())
    .join("\n");
}
