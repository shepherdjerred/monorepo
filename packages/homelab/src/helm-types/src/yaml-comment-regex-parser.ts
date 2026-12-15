import type { CommentWithMetadata } from "./yaml-comments.js";

type RegexCommentState = {
  pendingComment: string[];
  pendingCommentIndent: number;
  pendingDebugInfo: string[];
};

function resetPendingState(state: RegexCommentState): void {
  state.pendingComment = [];
  state.pendingCommentIndent = -1;
  state.pendingDebugInfo = [];
}

function stripLeadingHashes(trimmed: string): string {
  let commentText = trimmed;
  while (commentText.startsWith("#")) {
    commentText = commentText.slice(1);
  }
  return commentText.trim();
}

function processRegexCommentLine(
  line: string,
  trimmed: string,
  lineNum: number,
  state: RegexCommentState,
): void {
  const commentText = stripLeadingHashes(trimmed);

  // Skip commented-out YAML keys (these are not documentation)
  const looksLikeYAMLKeyLocal =
    /^[\w.-]+:\s*(?:\||$|[\w.-]+$|"[^"]*"$|'[^']*'$|[[{])/.test(commentText);
  if (looksLikeYAMLKeyLocal) {
    state.pendingDebugInfo.push(
      `Line ${String(lineNum)}: Commented-out YAML key detected: "${commentText}", discarding pending`,
    );
    resetPendingState(state);
    return;
  }

  const commentIndent = line.search(/\S/);
  if (state.pendingCommentIndent === -1) {
    state.pendingComment = [commentText];
    state.pendingCommentIndent = commentIndent;
    state.pendingDebugInfo = [
      `Line ${String(lineNum)}: Fresh start (indent=${String(commentIndent)}): "${commentText}"`,
    ];
    return;
  }

  if (
    commentIndent === state.pendingCommentIndent ||
    Math.abs(commentIndent - state.pendingCommentIndent) <= 2
  ) {
    state.pendingComment.push(commentText);
    state.pendingDebugInfo.push(
      `Line ${String(lineNum)}: Continuing (indent=${String(commentIndent)}): "${commentText}"`,
    );
    return;
  }

  state.pendingDebugInfo.push(
    `Line ${String(lineNum)}: Different indent (${String(commentIndent)} vs ${String(state.pendingCommentIndent)}), resetting`,
  );
  state.pendingComment = [commentText];
  state.pendingCommentIndent = commentIndent;
  state.pendingDebugInfo.push(
    `Line ${String(lineNum)}: New start: "${commentText}"`,
  );
}

function associateRegexKeyComment(params: {
  line: string;
  key: string;
  lineNum: number;
  state: RegexCommentState;
  comments: Map<string, CommentWithMetadata>;
}): void {
  const { line, key, lineNum, state, comments } = params;
  const keyIndent = line.search(/\S/);

  // Allow 2 space difference (for comment being indented slightly different)
  if (
    state.pendingCommentIndent === -1 ||
    Math.abs(keyIndent - state.pendingCommentIndent) <= 2
  ) {
    const commentText = state.pendingComment.join("\n");
    const debugInfo = [
      ...state.pendingDebugInfo,
      `Line ${String(lineNum)}: Associating with key "${key}"`,
    ].join("\n");

    comments.set(key, {
      text: commentText,
      metadata: {
        source: "REGEX",
        rawComment: commentText,
        indent: keyIndent,
        debugInfo,
      },
    });
  } else {
    state.pendingDebugInfo.push(
      `Line ${String(lineNum)}: Skipping key "${key}" due to indent mismatch (${String(keyIndent)} vs ${String(state.pendingCommentIndent)})`,
    );
  }

  resetPendingState(state);
}

/**
 * Regex-based fallback parser for comments that the YAML AST loses
 * This handles cases with commented-out YAML keys and inconsistent indentation
 * Returns comments with metadata for debugging
 */
export function parseCommentsWithRegex(
  yamlContent: string,
): Map<string, CommentWithMetadata> {
  const comments = new Map<string, CommentWithMetadata>();
  const lines = yamlContent.split("\n");
  const state: RegexCommentState = {
    pendingComment: [],
    pendingCommentIndent: -1,
    pendingDebugInfo: [],
  };

  lines.forEach((line, lineNum) => {
    const trimmed = line.trim();

    if (!trimmed) {
      if (
        state.pendingCommentIndent === -1 &&
        state.pendingComment.length > 0
      ) {
        state.pendingDebugInfo.push(
          `Line ${String(lineNum)}: Blank line after commented-out key, resetting pending`,
        );
        resetPendingState(state);
      }
      return;
    }

    if (trimmed.startsWith("#")) {
      processRegexCommentLine(line, trimmed, lineNum, state);
      return;
    }

    const keyMatch = /^([\w.-]+):\s/.exec(trimmed);
    const key = keyMatch?.[1];
    if (keyMatch && state.pendingComment.length > 0) {
      if (key !== "" && key != null) {
        associateRegexKeyComment({ line, key, lineNum, state, comments });
      }
      return;
    }

    if (state.pendingComment.length > 0) {
      state.pendingDebugInfo.push(
        `Line ${String(lineNum)}: Non-comment/non-key line, resetting pending`,
      );
    }
    resetPendingState(state);
  });

  return comments;
}
