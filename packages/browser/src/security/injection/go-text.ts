/**
 * Go's text rules, where JavaScript's differ enough to change a verdict. Go
 * strings are UTF-8 bytes, so code that decodes or measures text here holds
 * those bytes as a string with one character per byte.
 */

const GO_CLASSES: readonly (readonly [string, string])[] = [
  [String.raw`\b`, String.raw`(?-i:\b)`],
  [String.raw`\s`, String.raw`[\t\n\f\r ]`],
  [String.raw`\S`, String.raw`[^\t\n\f\r ]`],
  [String.raw`\w`, "[0-9A-Za-z_]"],
  [String.raw`\d`, "[0-9]"],
];
const GO_CLASSES_IN_SET = new Map([
  [String.raw`\s`, String.raw`\t\n\f\r `],
  [String.raw`\w`, "0-9A-Za-z_"],
  [String.raw`\d`, "0-9"],
  [String.raw`\-`, String.raw`\-`],
]);
const OUTSIDE_SET = new Map(GO_CLASSES);
/** Characters a `u` pattern may escape. Go also allows others. */
const SYNTAX = /[\^$\\.*+?()[\]{}|/]/u;

function translateEscape(escape: string, inSet: boolean): string {
  const known = (inSet ? GO_CLASSES_IN_SET : OUTSIDE_SET).get(escape);
  if (known !== undefined) return known;
  const [, character = ""] = escape;
  if (/[a-z\d]/iu.test(character) || SYNTAX.test(character)) return escape;
  return character;
}

/** Compiles a case-insensitive Go pattern to one that matches the same text. */
export function goRegExp(source: string, flags = "iu"): RegExp {
  let out = "";
  let inSet = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source.charAt(index);
    if (character === "\\") {
      index += 1;
      out += translateEscape(`\\${source.charAt(index)}`, inSet);
      continue;
    }
    if (character === "[") inSet = true;
    if (character === "]") inSet = false;
    out += character === "." && !inSet ? String.raw`[^\n]` : character;
  }
  return new RegExp(out, flags);
}

export function isAscii(text: string): boolean {
  return !/[^\0-\u{7F}]/u.test(text);
}

const EDGE_SPACE = /^\p{White_Space}+/u;

/** Go's strings.TrimSpace. */
export function trimSpace(text: string): string {
  const start = text.replace(EDGE_SPACE, "");
  let end = start.length;
  while (end > 0 && /\p{White_Space}/u.test(start.charAt(end - 1))) end -= 1;
  return start.slice(0, end);
}

/** Go's strings.Fields. */
export function fields(text: string): string[] {
  return text.split(/\p{White_Space}+/u).filter((field) => field !== "");
}

/** Go lowers each character on its own, so "İ" becomes a plain "i". */
export function toLower(text: string): string {
  return text.replaceAll("\u{130}", "i").toLowerCase();
}

/** The characters of a text, as Go's `[]rune` gives them. */
export function toRunes(text: string): string[] {
  const runes: string[] = [];
  for (const rune of text) runes.push(rune);
  return runes;
}

export function runeCount(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

export function toBytes(text: string): string {
  return isAscii(text) ? text : Buffer.from(text, "utf8").toString("latin1");
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const UTF8_SEQUENCE =
  /[\u{C2}-\u{DF}][\u{80}-\u{BF}]|\u{E0}[\u{A0}-\u{BF}][\u{80}-\u{BF}]|[\u{E1}-\u{EC}\u{EE}\u{EF}][\u{80}-\u{BF}]{2}|\u{ED}[\u{80}-\u{9F}][\u{80}-\u{BF}]|\u{F0}[\u{90}-\u{BF}][\u{80}-\u{BF}]{2}|[\u{F1}-\u{F3}][\u{80}-\u{BF}]{3}|\u{F4}[\u{80}-\u{8F}][\u{80}-\u{BF}]{2}|[\u{80}-\u{FF}]/gu;

/** Reads bytes as Go does: each invalid byte becomes one U+FFFD. */
export function fromBytes(byteText: string): string {
  if (isAscii(byteText)) return byteText;
  try {
    return strictUtf8.decode(Buffer.from(byteText, "latin1"));
  } catch {
    return byteText.replaceAll(UTF8_SEQUENCE, (sequence) =>
      sequence.length === 1
        ? "\u{FFFD}"
        : Buffer.from(sequence, "latin1").toString("utf8"),
    );
  }
}

export function shannonEntropy(text: string): number {
  const counts = new Map<string, number>();
  let total = 0;
  for (const rune of text) {
    counts.set(rune, (counts.get(rune) ?? 0) + 1);
    total += 1;
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const share = count / total;
    entropy -= share * (Math.log(share) / Math.log(2));
  }
  return entropy;
}
