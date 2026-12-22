import {
  parseDecisionBlock,
  type DecisionValidationError,
  type ExtractedDecisionBlock,
} from "./decision.ts";

type OpenFence = {
  readonly char: "`" | "~";
  readonly length: number;
  readonly indent: number;
  readonly isDecision: boolean;
  readonly line: number;
  readonly content: string[];
};

const CLOSING_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u;

/** Whether a manifest entry should be treated as a Markdown document. */
export function isMarkdownFile(path: string, mediaType: string): boolean {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
  const essence = (mediaType.split(";")[0] ?? "").trim().toLowerCase();
  return essence === "text/markdown" || ext === "md" || ext === "markdown";
}

function matchOpeningFence(
  rawLine: string,
  lineNumber: number,
): OpenFence | null {
  let indent = 0;
  while (indent < rawLine.length && rawLine[indent] === " ") {
    indent += 1;
    if (indent > 3) return null;
  }
  const first = rawLine[indent];
  if (first !== "`" && first !== "~") return null;
  let end = indent;
  while (end < rawLine.length && rawLine[end] === first) end += 1;
  const length = end - indent;
  if (length < 3) return null;
  const info = rawLine.slice(end);
  // CommonMark: backtick info strings cannot contain backtick characters.
  if (first === "`" && info.includes("`")) return null;
  const language = info.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  return {
    char: first,
    length,
    indent,
    isDecision: language === "decision",
    line: lineNumber,
    content: [],
  };
}

function isClosingFence(rawLine: string, open: OpenFence): boolean {
  const match = CLOSING_FENCE.exec(rawLine);
  if (match === null) return false;
  const marker = match[1] ?? "";
  return marker.startsWith(open.char) && marker.length >= open.length;
}

function stripIndent(line: string, maxSpaces: number): string {
  if (maxSpaces <= 0) return line;
  let removed = 0;
  while (removed < maxSpaces && line[removed] === " ") removed += 1;
  return line.slice(removed);
}

/**
 * Extracts top-level CommonMark fenced ```` ```decision ```` blocks from a
 * Markdown document while respecting nested fences (such as ```` ````markdown ````
 * examples) and 4-space indented code blocks.
 */
export function extractMarkdownDecisionBlocks(
  markdown: string,
): ExtractedDecisionBlock[] {
  const blocks: ExtractedDecisionBlock[] = [];
  let open: OpenFence | null = null;
  const lines = markdown.split(/\r?\n/u);

  for (const [offset, rawLine] of lines.entries()) {
    if (open === null) {
      open = matchOpeningFence(rawLine, offset + 1);
      continue;
    }
    if (isClosingFence(rawLine, open)) {
      if (open.isDecision) {
        blocks.push({
          index: blocks.length + 1,
          line: open.line,
          source: open.content.join("\n"),
        });
      }
      open = null;
      continue;
    }
    if (open.isDecision) {
      open.content.push(stripIndent(rawLine, open.indent));
    }
  }

  if (open?.isDecision === true) {
    blocks.push({
      index: blocks.length + 1,
      line: open.line,
      source: open.content.join("\n"),
    });
  }

  return blocks;
}

/** Validates every fenced ```` ```decision ```` block in a Markdown document. */
export function validateMarkdownDecisionBlocks(
  markdown: string,
): DecisionValidationError[] {
  const errors: DecisionValidationError[] = [];
  for (const block of extractMarkdownDecisionBlocks(markdown)) {
    const result = parseDecisionBlock(block.source);
    if (!result.ok) {
      errors.push({
        index: block.index,
        line: block.line,
        error: result.error,
      });
    }
  }
  return errors;
}

/** Formats decision-block validation errors for HTTP 400 upload responses. */
export function formatDecisionValidationError(
  filePath: string,
  errors: readonly DecisionValidationError[],
): string {
  const first = errors[0];
  if (first === undefined) {
    return `Invalid \`\`\`decision block in ${filePath}`;
  }
  if (errors.length === 1) {
    return `Invalid \`\`\`decision block in ${filePath} (block #${String(first.index)}, line ${String(first.line)}): ${first.error}`;
  }
  const summary = errors
    .map(
      (item) =>
        `block #${String(item.index)} (line ${String(item.line)}): ${item.error}`,
    )
    .join("; ");
  return `Invalid \`\`\`decision blocks in ${filePath}: ${summary}`;
}
