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
 * `@layer { … }` yields an empty string. `@media`, `@supports` and
 * `@container` do not create a layer namespace, so layers inside them are
 * top-level too; layers nested in another layer or rule are sublayers of it
 * and are not listed.
 */
export function topLevelLayerNames(source: string): string[] {
  const names: string[] = [];
  for (const match of layerScope(source).matchAll(
    /@layer(?=[\s{;])([^;{]*)/g,
  )) {
    const prelude = (match[1] ?? "").trim();
    names.push(
      ...(prelude === "" ? [""] : prelude.split(",").map((n) => n.trim())),
    );
  }
  return names;
}

/** At-rules whose blocks do not start a new layer namespace. */
const CONDITIONAL_GROUP = /^@(?:media|supports|container)\b/;

type ScopeState = {
  /** Per open brace: whether it keeps the top-level layer namespace. */
  readonly frames: boolean[];
  quote: string | undefined;
  /** The at-rule or selector text read since the last `;`, `{` or `}`. */
  segment: string;
  kept: string;
};

function inScope(state: ScopeState): boolean {
  return state.frames.every(Boolean);
}

/** Skips quoted strings; true when `character` belonged to one. */
function stepQuote(state: ScopeState, character: string): boolean {
  if (state.quote !== undefined) {
    if (character === state.quote) state.quote = undefined;
    return true;
  }
  if (character === '"' || character === "'") {
    state.quote = character;
    return true;
  }
  return false;
}

/** Tracks braces; true when `character` opened or closed a block. */
function stepBrace(state: ScopeState, character: string): boolean {
  if (character === "{") {
    const scoped = inScope(state);
    state.frames.push(scoped && CONDITIONAL_GROUP.test(state.segment.trim()));
    if (scoped) state.kept += character;
    state.segment = "";
    return true;
  }
  if (character === "}") {
    state.frames.pop();
    if (inScope(state)) state.kept += ";";
    state.segment = "";
    return true;
  }
  return false;
}

/**
 * The stylesheet's text in the top-level layer namespace: everything outside
 * braces, plus the insides of conditional group rules, with quoted strings
 * and the bodies of every other block (layers, style rules) removed.
 */
function layerScope(source: string): string {
  const state: ScopeState = {
    frames: [],
    quote: undefined,
    segment: "",
    kept: "",
  };
  for (const character of stripComments(source)) {
    if (stepQuote(state, character) || stepBrace(state, character)) continue;
    if (!inScope(state)) continue;
    state.kept += character;
    state.segment = character === ";" ? "" : state.segment + character;
  }
  return state.kept;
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
