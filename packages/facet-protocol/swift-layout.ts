/**
 * Lays generated Swift out the way `swift-format` does with
 * `packages/tasknotes-macos/.swift-format`, so the generators never shell out to
 * a formatter that only some hosts have. It knows the constructs the two Swift
 * generators emit and throws on any other over-long line of code.
 */
import { splitTopLevel } from "./rust-syntax.ts";

const COLUMN_LIMIT = 100;
const INDENT = "    ";

type Call = {
  /** Everything up to and including the opening parenthesis. */
  readonly head: string;
  readonly args: readonly string[];
  /** Whatever follows the closing parenthesis. */
  readonly tail: string;
};

function parseCall(text: string): Call {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  const tail = text.slice(close + 1);
  if (open === -1 || close < open || !["", ",", " {"].includes(tail)) {
    throw new Error(`Cannot lay out Swift line: ${text}`);
  }
  return {
    head: text.slice(0, open + 1),
    args: splitTopLevel(text.slice(open + 1, close), ",").map((arg) =>
      arg.trim(),
    ),
    tail,
  };
}

/** Packs arguments onto as few lines as fit; `suffix` follows the last one. */
function fillArguments(
  indent: string,
  args: readonly string[],
  suffix: string,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const [index, arg] of args.entries()) {
    const end = index === args.length - 1 ? suffix : ",";
    const item = `${arg}${end}`;
    const joined = `${current} ${item}`;
    if (current !== "" && joined.length <= COLUMN_LIMIT) {
      current = joined;
      continue;
    }
    if (current !== "") {
      lines.push(current);
      current = "";
    }
    if (indent.length + item.length <= COLUMN_LIMIT) {
      current = `${indent}${item}`;
    } else {
      lines.push(...wrapCall(indent, `${arg}${end}`));
    }
  }
  if (current !== "") {
    lines.push(current);
  }
  return lines;
}

/** A call keeps its closing parenthesis on the last argument's line. */
function wrapCall(indent: string, text: string): string[] {
  // A nested last argument carries its enclosing calls' closers, as in `"a"))`.
  const closers = /\)*,?$/u.exec(text)?.[0] ?? "";
  const ownClosers = closers.includes(")") ? ")" : "";
  const outer = closers.slice(ownClosers.length);
  const call = parseCall(text.slice(0, text.length - outer.length));
  return [
    `${indent}${call.head}`,
    ...fillArguments(`${indent}${INDENT}`, call.args, `)${call.tail}${outer}`),
  ];
}

/** A signature puts `) {` on its own line, or only the brace if that suffices. */
function wrapSignature(indent: string, text: string): string[] {
  const call = parseCall(text);
  const withoutBrace = `${indent}${text.slice(0, -" {".length)}`;
  if (withoutBrace.length <= COLUMN_LIMIT) {
    return [withoutBrace, `${indent}{`];
  }
  return [
    `${indent}${call.head}`,
    ...fillArguments(`${indent}${INDENT}`, call.args, ""),
    `${indent}) {`,
  ];
}

function layoutLine(line: string): string[] {
  const text = line.trim();
  if (text === "") {
    return [""];
  }
  const leading = /^\s*/u.exec(line)?.[0] ?? "";
  const indent = leading.replaceAll("\t", INDENT);
  const joined = `${indent}${text}`;
  if (joined.length <= COLUMN_LIMIT || text.startsWith("//")) {
    return [joined];
  }
  return text.endsWith(" {")
    ? wrapSignature(indent, text)
    : wrapCall(indent, text);
}

export function layoutSwift(source: string): string {
  const lines = source.split("\n").flatMap((line) => layoutLine(line));
  for (const line of lines) {
    if (line.length > COLUMN_LIMIT && !line.trim().startsWith("//")) {
      throw new Error(`Swift line exceeds ${String(COLUMN_LIMIT)}: ${line}`);
    }
  }
  return lines.join("\n");
}
