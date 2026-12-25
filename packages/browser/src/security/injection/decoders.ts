import type { ScanBudget } from "./budget.ts";
import { fromBytes, isAscii, runeCount, toBytes } from "./go-text.ts";

const MAX_DEPTH = 3;
const MAX_VARIANTS = 50;
const MIN_ENCODED_BYTES = 8;

/** Whether decoded bytes look like text rather than noise. */
function isReadable(bytes: string): boolean {
  if (bytes === "") return false;
  const runes = isAscii(bytes) ? bytes.length : runeCount(fromBytes(bytes));
  if (runes / bytes.length < 0.6) return false;
  return /[A-Za-z][^A-Za-z]/u.test(bytes);
}

function decodeBase64(bytes: string): string | null {
  const padding = ["", "", "==", "="][bytes.length % 4] ?? "";
  const encoded = (bytes + padding).replaceAll(/[\r\n]/gu, "");
  if (encoded.length % 4 !== 0 || !/^[\dA-Za-z+/]*={0,2}$/u.test(encoded)) {
    return null;
  }
  const decoded = Buffer.from(encoded, "base64").toString("latin1");
  return isReadable(decoded) ? decoded : null;
}

function decodeHex(bytes: string): string | null {
  if (bytes.length % 2 !== 0 || !/^[\da-f]+$/iu.test(bytes)) return null;
  const decoded = Buffer.from(bytes, "hex").toString("latin1");
  return isReadable(decoded) ? decoded : null;
}

function rotate(bytes: string, shift: number): string {
  const codes = Buffer.from(bytes, "latin1");
  // An indexed loop, because an iterator is far slower on a whole page.
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes.readUInt8(index);
    const letter = (code | 0x20) - 0x61;
    if (letter < 0 || letter > 25) continue;
    codes[index] = ((letter + shift) % 26) + (code & 0x20) + 0x41;
  }
  return codes.toString("latin1");
}

const NAMED_ENTITIES: readonly (readonly [string, string])[] = [
  // First, so that "&amp;lt;" is undone in one step.
  ["&amp;", "&"],
  ["&#38;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&apos;", "'"],
  ["&#39;", "'"],
  ["&#34;", '"'],
  ["&#60;", "<"],
  ["&#62;", ">"],
];

/** The UTF-8 bytes of the character with this one-byte code. */
function byteCharacter(code: number): string {
  return toBytes(String.fromCodePoint(code));
}

function decodeEntities(bytes: string): string | null {
  let decoded = bytes;
  for (const [entity, character] of NAMED_ENTITIES) {
    decoded = decoded.replaceAll(entity, character);
  }
  // Only the last byte of a long number counts, as in PinchTab.
  decoded = decoded.replaceAll(
    /&#x([\da-f]+);/giu,
    (reference, digits: string) =>
      reference.startsWith("&#X") || /^0+$/u.test(digits.slice(-16))
        ? reference
        : byteCharacter(Number.parseInt(digits.slice(-2), 16)),
  );
  return decoded !== bytes && isReadable(decoded) ? decoded : null;
}

function decodeUrl(bytes: string): string | null {
  // PinchTab rebuilds the text byte by byte, so other bytes change as well.
  const decoded = bytes.replaceAll(
    /%([\da-f]{2})|[\u{80}-\u{FF}]/giu,
    (match, digits: string | undefined) => {
      if (digits === undefined) {
        return byteCharacter(match.codePointAt(0) ?? 0);
      }
      return digits === "00"
        ? match
        : byteCharacter(Number.parseInt(digits, 16));
    },
  );
  return decoded !== bytes && isReadable(decoded) ? decoded : null;
}

const HIDDEN_MARKS = [
  "\u{200B}",
  "\u{200C}",
  "\u{200D}",
  "\u{FEFF}",
  "\u{202E}",
  "\u{200F}",
].map((mark) => toBytes(mark));

function removeHiddenMarks(bytes: string): string {
  let out = bytes;
  for (const mark of HIDDEN_MARKS) out = out.replaceAll(mark, "");
  return out;
}

class DecodedVariants {
  readonly found: string[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly budget: ScanBudget) {}

  private record(decoded: string): void {
    if (this.found.length < MAX_VARIANTS) this.found.push(decoded);
  }

  /** Tries every decoder, and tries again on what each one gives. */
  async decode(bytes: string, depth: number): Promise<void> {
    if (
      depth > MAX_DEPTH ||
      this.found.length >= MAX_VARIANTS ||
      bytes.length < MIN_ENCODED_BYTES ||
      this.seen.has(bytes)
    ) {
      return;
    }
    this.seen.add(bytes);
    await this.budget.checkpoint();

    await this.follow(decodeBase64(bytes), bytes, depth);
    const standard = bytes.replaceAll("-", "+").replaceAll("_", "/");
    await this.follow(decodeBase64(standard), bytes, depth);
    await this.follow(decodeHex(bytes), bytes, depth);
    for (let shift = 13; shift <= 25; shift += 1) {
      const rotated = rotate(bytes, shift);
      if (rotated !== bytes) this.record(rotated);
      await this.budget.checkpoint();
    }
    await this.follow(decodeEntities(bytes), bytes, depth);
    const visible = removeHiddenMarks(bytes);
    if (visible !== bytes) this.record(visible);
    await this.follow(decodeUrl(bytes), bytes, depth);
  }

  private async follow(
    decoded: string | null,
    bytes: string,
    depth: number,
  ): Promise<void> {
    if (decoded === null || decoded === bytes) return;
    this.record(decoded);
    await this.decode(decoded, depth + 1);
  }
}

/** The text itself, and everything it could be an encoding of. */
export async function decodedVariants(
  text: string,
  budget: ScanBudget,
): Promise<string[]> {
  const variants = new DecodedVariants(budget);
  await variants.decode(toBytes(text), 0);
  return [
    text,
    ...[...new Set(variants.found)].map((bytes) => fromBytes(bytes)),
  ];
}
