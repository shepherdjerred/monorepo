/** Decoding of MIME text: transfer encodings, encoded words, HTML. */

/** Mail labelled ISO-8859-1 often holds the windows-1252 additions. */
const WESTERN_CHARSETS = new Map<string, "windows-1252" | "iso-8859-15">([
  ["iso-8859-1", "windows-1252"],
  ["iso-8859-15", "iso-8859-15"],
  ["windows-1252", "windows-1252"],
]);

/** Everything but the Western single-byte charsets reads as UTF-8. */
function decodeBytes(bytes: Uint8Array, charset: string | null): string {
  const label = WESTERN_CHARSETS.get((charset ?? "").toLowerCase()) ?? "utf8";
  return new TextDecoder(label, { fatal: false }).decode(bytes);
}

function quotedPrintableBytes(input: string): Uint8Array {
  const unwrapped = input.replaceAll(/=\r?\n/gu, "");
  const bytes: number[] = [];
  for (let i = 0; i < unwrapped.length; i += 1) {
    if (
      unwrapped[i] === "=" &&
      i + 2 < unwrapped.length &&
      /^[0-9a-f]{2}$/iu.test(unwrapped.slice(i + 1, i + 3))
    ) {
      bytes.push(Number.parseInt(unwrapped.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push((unwrapped.codePointAt(i) ?? 0) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

export function decodeBodyByTransferEncoding(
  body: string,
  transferEncoding: string | null,
  contentType: string,
): string {
  const charset = /charset\s*=\s*"?([^";\s]+)/iu.exec(contentType)?.[1] ?? null;
  const encoding = transferEncoding?.trim().toLowerCase() ?? "";
  if (encoding === "base64") {
    return decodeBytes(
      Buffer.from(body.replaceAll(/\s+/gu, ""), "base64"),
      charset,
    );
  }
  if (encoding === "quoted-printable") {
    return decodeBytes(quotedPrintableBytes(body), charset);
  }
  return body;
}

/** Decodes RFC 2047 encoded words (`=?utf-8?Q?...?=`) in a header value. */
export function decodeEncodedWords(value: string): string {
  return value
    .replaceAll(/\?=\s+(?==\?)/gu, "?=")
    .replaceAll(
      /=\?([^?\s]+)\?([bq])\?([^?]*)\?=/giu,
      (_match, charset: string, encoding: string, text: string) =>
        decodeBytes(
          encoding.toLowerCase() === "b"
            ? Buffer.from(text, "base64")
            : quotedPrintableBytes(text.replaceAll("_", " ")),
          charset,
        ),
    );
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  zwnj: "",
  shy: "",
  dollar: "$",
  bull: "•",
  middot: "·",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
  reg: "®",
  trade: "™",
};

function decodeEntities(text: string): string {
  return text.replaceAll(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/giu,
    (match, decimal?: string, hex?: string, name?: string) => {
      if (name !== undefined) {
        return NAMED_ENTITIES[name.toLowerCase()] ?? match;
      }
      const code =
        decimal === undefined
          ? Number.parseInt(hex ?? "", 16)
          : Number.parseInt(decimal, 10);
      const isScalar =
        code > 0 && code <= 0x10_ff_ff && (code < 0xd8_00 || code > 0xdf_ff);
      return isScalar ? String.fromCodePoint(code) : "";
    },
  );
}

const LINE_BREAK_TAGS = new Set([
  "br",
  "p",
  "pre",
  "div",
  "li",
  "ul",
  "ol",
  "table",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

type OpenRow = {
  readonly start: number;
  cells: number;
  hasInnerRow: boolean;
};

/**
 * Collects the visible text of an HTML body, one line per block. The cells of
 * a table row stay on one line, because receipts put an item and its price in
 * neighbouring cells. Rows that only lay out other rows are left alone.
 */
class HtmlTextCollector {
  private readonly parts: string[] = [];
  private readonly rows: OpenRow[] = [];
  private isPreformatted = false;

  text(raw: string): void {
    if (raw.length === 0) return;
    const spaces = this.isPreformatted ? /[^\S\n]+/gu : /\s+/gu;
    this.parts.push(decodeEntities(raw).replaceAll(spaces, " "));
  }

  tag(name: string, closing: boolean): void {
    if (name === "pre") this.isPreformatted = !closing;
    if (name === "tr") {
      if (closing) this.closeRow();
      else this.openRow();
      return;
    }
    if (!closing && (name === "td" || name === "th")) {
      const row = this.rows.at(-1);
      if (row !== undefined) row.cells += 1;
    }
    this.parts.push(LINE_BREAK_TAGS.has(name) ? "\n" : " ");
  }

  finish(): string {
    return this.parts
      .join("")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .join("\n");
  }

  private openRow(): void {
    const parent = this.rows.at(-1);
    if (parent !== undefined) parent.hasInnerRow = true;
    this.parts.push("\n");
    this.rows.push({
      start: this.parts.length,
      cells: 0,
      hasInnerRow: false,
    });
  }

  private closeRow(): void {
    const row = this.rows.pop();
    if (row !== undefined && row.cells > 1 && !row.hasInnerRow) {
      const line = this.parts.splice(row.start).join("");
      this.parts.push(line.replaceAll("\n", " "));
    }
    this.parts.push("\n");
  }
}

/** Position after the element's end tag, or the end of an unclosed one. */
function skipElement(html: string, from: number, name: string): number {
  const end = name === "style" ? /<\/style\s*>/giu : /<\/script\s*>/giu;
  end.lastIndex = from;
  return end.exec(html) === null ? html.length : end.lastIndex;
}

function skipComment(html: string, from: number): number {
  const end = html.indexOf("-->", from);
  return end === -1 ? html.length : end + 3;
}

/** Single forward scan, so hostile markup cannot make it quadratic. */
export function htmlToText(html: string): string {
  const collector = new HtmlTextCollector();
  let position = 0;
  while (position < html.length) {
    const open = html.indexOf("<", position);
    if (open === -1) break;
    collector.text(html.slice(position, open));
    if (html.startsWith("<!--", open)) {
      position = skipComment(html, open + 4);
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9]*)/iu.exec(html.slice(open, open + 16));
    if (name === null && !/^<[/!?]/u.test(html.slice(open, open + 2))) {
      collector.text("<");
      position = open + 1;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close === -1) return collector.finish();
    const tagName = (name?.[1] ?? "").toLowerCase();
    const closing = html[open + 1] === "/";
    collector.tag(tagName, closing);
    position =
      !closing && (tagName === "style" || tagName === "script")
        ? skipElement(html, close + 1, tagName)
        : close + 1;
  }
  collector.text(html.slice(position));
  return collector.finish();
}
