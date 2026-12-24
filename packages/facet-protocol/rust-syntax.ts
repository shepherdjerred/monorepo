/** Lexing of the Rust subset that `src/lib.rs` is allowed to use. */

export type RawDeclaration = {
  readonly kind: "enum" | "struct";
  readonly name: string;
  readonly attributes: readonly string[];
  readonly body: string;
};

/** A capture group the pattern guarantees; throws if the pattern changes. */
export function requireGroup(match: RegExpExecArray, index: number): string {
  const group = match[index];
  if (group === undefined) {
    throw new Error(`Capture group ${String(index)} missing in '${match[0]}'.`);
  }
  return group;
}

/** Index just past the string literal whose opening quote is at `openQuote`. */
function skipStringLiteral(source: string, openQuote: number): number {
  let i = openQuote + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === '"') {
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function skipLineComment(source: string, start: number): number {
  let i = start + 2;
  while (i < source.length && source[i] !== "\n") {
    i += 1;
  }
  return i;
}

/** Skips a block comment, keeping its newlines so later text stays on its line. */
function skipBlockComment(
  source: string,
  start: number,
): { readonly newlines: string; readonly endIndex: number } {
  const close = source.indexOf("*/", start + 2);
  if (close === -1) {
    throw new Error("Unterminated block comment in Rust protocol source.");
  }
  const newlines = source.slice(start + 2, close).replaceAll(/[^\n]/gu, "");
  return { newlines, endIndex: close + 2 };
}

export function stripRustComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source.charAt(i);
    const next = source[i + 1];

    if (ch === '"') {
      const end = skipStringLiteral(source, i);
      out += source.slice(i, end);
      i = end;
    } else if (ch === "/" && next === "/") {
      i = skipLineComment(source, i);
    } else if (ch === "/" && next === "*") {
      const comment = skipBlockComment(source, i);
      out += comment.newlines;
      i = comment.endIndex;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function skipWhitespace(source: string, start: number): number {
  let i = start;
  while (i < source.length && /\s/u.test(source.charAt(i))) {
    i += 1;
  }
  return i;
}

export function readBalanced(
  source: string,
  openIndex: number,
  openChar: string,
  closeChar: string,
): { readonly content: string; readonly endIndex: number } {
  if (source[openIndex] !== openChar) {
    throw new Error(
      `Expected '${openChar}' at offset ${String(openIndex)}, found '${String(source[openIndex])}'.`,
    );
  }
  let depth = 1;
  let i = openIndex + 1;
  while (i < source.length && depth > 0) {
    const ch = source.charAt(i);
    if (ch === '"') {
      i = skipStringLiteral(source, i);
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return {
          content: source.slice(openIndex + 1, i),
          endIndex: i + 1,
        };
      }
    }
    i += 1;
  }
  throw new Error(
    `Unclosed '${openChar}' starting at offset ${String(openIndex)}.`,
  );
}

/** Which pair each bracket belongs to, and how it moves that pair's depth. */
const BRACKETS = new Map(
  ["<>", "()", "[]", "{}"].flatMap((pair) => [
    [pair.charAt(0), { pair, step: 1 }],
    [pair.charAt(1), { pair, step: -1 }],
  ]),
);

export function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = [];
  const depths = new Map<string, number>();
  let start = 0;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charAt(i);
    if (ch === '"') {
      i = skipStringLiteral(input, i) - 1;
      continue;
    }

    const bracket = BRACKETS.get(ch);
    if (bracket !== undefined) {
      depths.set(bracket.pair, (depths.get(bracket.pair) ?? 0) + bracket.step);
    } else if (
      ch === separator &&
      [...depths.values()].every((depth) => depth === 0)
    ) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }

  parts.push(input.slice(start));
  return parts;
}

/** Index just past a `use` statement, which may not carry attributes. */
function skipUseStatement(
  source: string,
  start: number,
  pendingAttributes: readonly string[],
): number {
  if (pendingAttributes.length > 0) {
    throw new Error(
      `Unexpected attributes before 'use' statement: ${pendingAttributes.join(", ")}`,
    );
  }
  const semi = source.indexOf(";", start);
  if (semi === -1) {
    throw new Error("Unterminated 'use' statement in Rust protocol source.");
  }
  return semi + 1;
}

export function extractDeclarations(cleanSource: string): RawDeclaration[] {
  const declarations: RawDeclaration[] = [];
  let pendingAttributes: string[] = [];
  let i = 0;

  while (i < cleanSource.length) {
    i = skipWhitespace(cleanSource, i);
    if (i >= cleanSource.length) {
      break;
    }

    if (cleanSource.startsWith("use ", i)) {
      i = skipUseStatement(cleanSource, i, pendingAttributes);
      continue;
    }

    if (cleanSource.startsWith("#[", i)) {
      const balanced = readBalanced(cleanSource, i + 1, "[", "]");
      pendingAttributes.push(balanced.content.trim());
      i = balanced.endIndex;
      continue;
    }

    const rest = cleanSource.slice(i);
    const declMatch = /^(?:pub\s+)?(enum|struct)\s+([A-Z_a-z]\w*)\s*\{/u.exec(
      rest,
    );
    if (declMatch === null) {
      throw new Error(
        `Unexpected top-level Rust syntax near: "${rest.slice(0, 80).trim()}"`,
      );
    }

    const kind = declMatch[1] === "enum" ? "enum" : "struct";
    const name = requireGroup(declMatch, 2);
    const openBraceOffset = i + declMatch[0].length - 1;
    const bodyBlock = readBalanced(cleanSource, openBraceOffset, "{", "}");

    declarations.push({
      kind,
      name,
      attributes: pendingAttributes,
      body: bodyBlock.content,
    });
    pendingAttributes = [];
    i = bodyBlock.endIndex;
  }

  if (pendingAttributes.length > 0) {
    throw new Error(
      `Dangling attributes at end of Rust protocol source: ${pendingAttributes.join(", ")}`,
    );
  }

  return declarations;
}
