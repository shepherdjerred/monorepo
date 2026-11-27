/** One style rule or at-rule block of a stylesheet, as the checks read it. */
export type CssBlock = {
  /** The selector list or at-rule prelude, trimmed. */
  readonly prelude: string;
  /** The at-rule chain around the block, outermost first (e.g. `@media …`). */
  readonly context: readonly string[];
  /** Whether the block sits inside a style rule (native CSS nesting). */
  readonly nested: boolean;
  /** `prop: value` pairs written directly in the block. */
  readonly declarations: readonly CssDeclaration[];
};

export type CssDeclaration = {
  readonly property: string;
  readonly value: string;
};

export function stripComments(css: string): string {
  return css.replaceAll(/\/\*[\s\S]*?\*\//g, "");
}

function declarationsOf(text: string): CssDeclaration[] {
  return text
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.includes(":"))
    .map((part) => {
      const colon = part.indexOf(":");
      return {
        property: part.slice(0, colon).trim().toLowerCase(),
        value: part.slice(colon + 1).trim(),
      };
    });
}

type Frame = {
  prelude: string;
  context: string[];
  nested: boolean;
  text: string;
};

/** Opens a block: the text since the last `;` or `}` is its prelude. */
function open(stack: Frame[], frame: Frame): void {
  const split = Math.max(
    frame.text.lastIndexOf(";"),
    frame.text.lastIndexOf("}"),
  );
  const prelude = frame.text.slice(split + 1).trim();
  frame.text = frame.text.slice(0, split + 1);
  const context = frame.prelude.startsWith("@")
    ? [...frame.context, frame.prelude]
    : frame.context;
  const nested =
    frame.nested || (frame.prelude !== "" && !frame.prelude.startsWith("@"));
  stack.push({ prelude, context, nested, text: "" });
}

/** Closes the innermost block and records it. */
function close(stack: Frame[], blocks: CssBlock[]): void {
  const closed = stack.pop();
  const parent = stack.at(-1);
  if (closed === undefined || parent === undefined) return;
  blocks.push({
    prelude: closed.prelude,
    context: closed.context,
    nested: closed.nested,
    declarations: declarationsOf(closed.text),
  });
  parent.text += ";";
}

/**
 * Splits a stylesheet into blocks. It understands nesting (at-rules and
 * native CSS nesting) and quoted strings, which is all the checks need; it
 * is not a validating parser.
 */
export function parseCss(source: string): CssBlock[] {
  const blocks: CssBlock[] = [];
  const stack: Frame[] = [
    { prelude: "", context: [], nested: false, text: "" },
  ];
  let quote: string | undefined;
  for (const character of stripComments(source)) {
    const frame = stack.at(-1);
    if (frame === undefined) break;
    const structural =
      quote === undefined && (character === "{" || character === "}");
    if (structural && character === "{") open(stack, frame);
    else if (structural) close(stack, blocks);
    else frame.text += character;
    if (character === quote) quote = undefined;
    else if (quote === undefined && (character === '"' || character === "'")) {
      quote = character;
    }
  }
  return blocks;
}

/**
 * The names an `@layer` at the top of the stylesheet declares, in source
 * order, for both `@layer a, b;` and `@layer a { … }`; an anonymous
 * `@layer { … }` yields an empty string. Layers nested in another block
 * are sublayers of it and are not listed.
 */
export function topLevelLayerNames(source: string): string[] {
  const names: string[] = [];
  for (const match of outsideBlocks(source).matchAll(
    /@layer(?=[\s{;])([^;{]*)/g,
  )) {
    const prelude = (match[1] ?? "").trim();
    names.push(
      ...(prelude === "" ? [""] : prelude.split(",").map((n) => n.trim())),
    );
  }
  return names;
}

/** The stylesheet with everything inside `{ … }` and quotes removed. */
function outsideBlocks(source: string): string {
  let depth = 0;
  let quote: string | undefined;
  let kept = "";
  for (const character of stripComments(source)) {
    const closing = character === quote;
    const opening = quote === undefined && /["']/.test(character);
    const before = depth;
    if (quote === undefined && character === "{") depth += 1;
    else if (quote === undefined && character === "}") depth -= 1;
    if (before === 0 && quote === undefined && !opening && character !== "}") {
      kept += character;
    }
    if (closing) quote = undefined;
    else if (opening) quote = character;
  }
  return kept;
}

/** Whether a block is a style rule (its prelude is a selector list). */
export function isStyleRule(block: CssBlock): boolean {
  return (
    !block.prelude.startsWith("@") &&
    !block.context.some((at) => /^@(?:-webkit-)?keyframes\b/.test(at))
  );
}

/** Splits on `separator` outside parentheses and brackets. */
export function splitTopLevel(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of text) {
    if (character === "(" || character === "[") depth += 1;
    if (character === ")" || character === "]") depth -= 1;
    if (depth === 0 && separator.test(character)) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** The selectors of a style rule's selector list. */
export function selectorsOf(block: CssBlock): string[] {
  return splitTopLevel(block.prelude, /,/);
}

/**
 * The compound a selector styles: the last one after any combinator, with
 * `:not()` and `:has()` arguments removed (they only filter the subject).
 */
export function subjectOf(selector: string): string {
  const compounds = splitTopLevel(selector, /[\s>+~]/);
  const last = compounds.at(-1) ?? "";
  return last.replaceAll(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, "");
}

/** Every class name in a selector. */
export function classesOf(selector: string): string[] {
  return [...selector.matchAll(/\.(-?[_a-z][\w-]*)/gi)]
    .map((match) => match[1] ?? "")
    .filter((name) => name !== "");
}
