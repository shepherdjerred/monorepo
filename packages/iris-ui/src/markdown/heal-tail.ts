const FENCE_RE = /^(`{3,}|~{3,})/u;

function findUnclosedFence(tail: string): string | null {
  let openFence: string | null = null;
  for (const line of tail.split("\n")) {
    const trimmed = line.trimStart();
    if (openFence !== null) {
      if (
        trimmed.startsWith(openFence) &&
        trimmed.slice(openFence.length).trim() === ""
      ) {
        openFence = null;
      }
      continue;
    }
    const fenceMatch = FENCE_RE.exec(trimmed);
    if (fenceMatch?.[1] !== undefined) {
      openFence = fenceMatch[1];
    }
  }
  return openFence;
}

export function isEscaped(text: string, index: number): boolean {
  let count = 0;
  let pos = index - 1;
  while (pos >= 0 && text[pos] === "\\") {
    count += 1;
    pos -= 1;
  }
  return count % 2 === 1;
}

function advanceBacktickRun(text: string, start: number): number {
  let end = start;
  while (end < text.length && text[end] === "`") end += 1;
  return end;
}

export function skipInlineBackticks(text: string, start: number): number {
  const tickEnd = advanceBacktickRun(text, start);
  const tickCount = tickEnd - start;
  let pos = tickEnd;
  while (pos < text.length) {
    if (text[pos] !== "`") {
      pos += 1;
      continue;
    }
    const closeEnd = advanceBacktickRun(text, pos);
    if (closeEnd - pos === tickCount) return closeEnd;
    pos = closeEnd;
  }
  return tickEnd;
}

function hasUnclosedDisplayBracketMath(text: string): boolean {
  let open = false;
  let index = 0;
  while (index < text.length - 1) {
    if (text[index] === "`") {
      index = skipInlineBackticks(text, index);
      continue;
    }
    if (text[index] === "\\" && !isEscaped(text, index)) {
      const next = text[index + 1];
      if (next === "[") {
        open = true;
        index += 2;
        continue;
      }
      if (next === "]" && open) {
        open = false;
        index += 2;
        continue;
      }
    }
    index += 1;
  }
  return open;
}

/**
 * Lightweight, zero-dependency syntax healer modeled on Vercel's `remend`.
 * Runs ONLY on the active streaming tail block so incomplete bold, inline code,
 * fences, math blocks, and partial links never flash raw syntax mid-stream.
 */
export function healStreamingMarkdownTail(tail: string): string {
  if (tail === "") return "";

  const openFence = findUnclosedFence(tail);
  if (openFence !== null) {
    return `${tail}\n${openFence}`;
  }

  let healed = tail.replace(/!?\[([^\]\n]+)\]\([^)\n]*$/u, "$1");

  const mathFenceCount = (healed.match(/\$\$/gu) ?? []).length;
  if (mathFenceCount % 2 === 1) {
    return `${healed}\n$$`;
  }

  if (hasUnclosedDisplayBracketMath(healed)) {
    return `${healed}\n\\]`;
  }

  const inlineBackticks = (healed.match(/`/gu) ?? []).length;
  if (inlineBackticks % 2 === 1) {
    return `${healed}\``;
  }

  const boldMarkers = (healed.match(/\*\*/gu) ?? []).length;
  if (boldMarkers % 2 === 1) {
    healed = `${healed}**`;
  }

  const withoutBold = healed.replaceAll("**", "");
  const singleStars = (withoutBold.match(/(?<![\s*])\*|\*(?!\s)/gu) ?? [])
    .length;
  if (singleStars % 2 === 1) {
    healed = `${healed}*`;
  }

  return healed;
}
