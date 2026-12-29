const FENCE_RE = /^(`{3,}|~{3,})/u;
const REF_DEF_RE = /^\s{0,3}\[[^\]]+\]:\s/mu;
const FOOTNOTE_RE = /\[\^[^\]]+\]/u;

type ScannerState = {
  activeFence: string | null;
  inMathBlock: boolean;
  current: string[];
  blocks: string[];
};

function processLine(state: ScannerState, line: string): void {
  const trimmed = line.trimStart();

  if (state.activeFence !== null) {
    state.current.push(line);
    if (
      trimmed.startsWith(state.activeFence) &&
      trimmed.slice(state.activeFence.length).trim() === ""
    ) {
      state.activeFence = null;
    }
    return;
  }

  if (state.inMathBlock) {
    state.current.push(line);
    if (trimmed === "$$") state.inMathBlock = false;
    return;
  }

  const fenceMatch = FENCE_RE.exec(trimmed);
  if (fenceMatch?.[1] !== undefined) {
    state.activeFence = fenceMatch[1];
    state.current.push(line);
    return;
  }

  if (trimmed === "$$") {
    state.inMathBlock = true;
    state.current.push(line);
    return;
  }

  if (trimmed === "") {
    if (state.current.length > 0) {
      state.blocks.push(state.current.join("\n"));
      state.current = [];
    }
    return;
  }

  state.current.push(line);
}

/**
 * Stateful block-boundary scanner that splits streaming Markdown into settled
 * blocks (memoized via React.memo) plus one active tail block.
 * Falls back to a single block when reference link definitions or footnotes exist.
 */
export function splitMarkdownBlocks(markdown: string): readonly string[] {
  if (markdown === "") return [];
  if (REF_DEF_RE.test(markdown) || FOOTNOTE_RE.test(markdown)) {
    return [markdown];
  }

  const state: ScannerState = {
    activeFence: null,
    inMathBlock: false,
    current: [],
    blocks: [],
  };

  for (const line of markdown.split("\n")) {
    processLine(state, line);
  }
  if (state.current.length > 0) {
    state.blocks.push(state.current.join("\n"));
  }
  return state.blocks;
}
