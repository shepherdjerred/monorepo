import { parseFragment } from "parse5";

/** No character reference has a longer name. */
const MAX_NAME = 40;
const WINDOWS_1252 = new TextDecoder("windows-1252");

function character(value: number): string {
  if (value >= 0x80 && value <= 0x9f) {
    return WINDOWS_1252.decode(Uint8Array.of(value));
  }
  const valid =
    value > 0 && value <= 0x10_ff_ff && !(value >= 0xd8_00 && value <= 0xdf_ff);
  return valid ? String.fromCodePoint(value) : "\u{FFFD}";
}

/** Go adds up the digits in 32 bits, so a huge number can still be a letter. */
function wrappedNumber(digits: string, radix: 10 | 16): number {
  let value = 0;
  for (const digit of digits.replace(";", "")) {
    value = Math.imul(value * radix + Number.parseInt(digit, radix), 1);
  }
  return value;
}

function replaceReferences(
  text: string,
  pattern: RegExp,
  toNumber: (digits: string, radix: 10 | 16) => number,
): string {
  if (!text.includes("&")) return text;
  const names = new Map<string, string>();
  return text.replaceAll(
    pattern,
    (reference, hex: string | undefined, decimal: string | undefined) => {
      if (hex !== undefined) return character(toNumber(hex, 16));
      if (decimal !== undefined) return character(toNumber(decimal, 10));
      const name = reference.slice(0, MAX_NAME);
      let decoded = names.get(name);
      if (decoded === undefined) {
        const [node] = parseFragment(name).childNodes;
        decoded = node !== undefined && "value" in node ? node.value : name;
        names.set(name, decoded);
      }
      return decoded + reference.slice(MAX_NAME);
    },
  );
}

/** Go's html.UnescapeString, which skips one digit without a semicolon. */
export function unescapeHtml(text: string): string {
  return replaceReferences(
    text,
    /&(?:#[xX]([\da-fA-F]*;|[\da-fA-F]+)|#(\d+;|\d{2,})|[\da-zA-Z]+;?)/gu,
    wrappedNumber,
  );
}

/** PinchTab's HTML parser reads references in comments, unlike a browser. */
export function unescapeComment(text: string): string {
  return replaceReferences(
    text,
    /&(?:#[xX]([\da-fA-F]+);?|#(\d+);?|[\da-zA-Z]+;?)/gu,
    (digits, radix) => Number.parseInt(digits, radix),
  );
}
