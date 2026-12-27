export type ParsedHeaders = ReadonlyMap<string, readonly string[]>;

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: false });
const UTF8_ENCODER = new TextEncoder();

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeUtf8Bytes(rawBytes: Uint8Array): string {
  return UTF8_DECODER.decode(rawBytes);
}

function decodeBytesWithCharset(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset.trim().toLowerCase(), {
      fatal: false,
    }).decode(bytes);
  } catch {
    return UTF8_DECODER.decode(bytes);
  }
}

function decodeBase64ToBytes(encoded: string): Uint8Array {
  try {
    return Uint8Array.from(
      Buffer.from(encoded.replaceAll(/\s+/gu, ""), "base64"),
    );
  } catch {
    return new Uint8Array();
  }
}

function pushCodePointBytes(
  bytes: number[],
  text: string,
  index: number,
): number {
  const cp = text.codePointAt(index);
  if (cp === undefined) {
    return 1;
  }
  const step = cp > 0xff_ff ? 2 : 1;
  if (cp <= 0xff) {
    bytes.push(cp);
  } else {
    for (const b of UTF8_ENCODER.encode(text.slice(index, index + step))) {
      bytes.push(b);
    }
  }
  return step;
}

function decodeQuotedPrintableToBytes(
  encoded: string,
  isHeaderQ: boolean,
): Uint8Array {
  const unfolded = isHeaderQ
    ? encoded.replaceAll("_", " ")
    : encoded.replaceAll(/=\r?\n/gu, "");
  const bytes: number[] = [];
  let i = 0;
  while (i < unfolded.length) {
    const hex = unfolded[i] === "=" ? unfolded.slice(i + 1, i + 3) : "";
    if (/^[0-9a-f]{2}$/iu.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 3;
      continue;
    }
    i += pushCodePointBytes(bytes, unfolded, i);
  }
  return new Uint8Array(bytes);
}

/**
 * Decodes RFC 2047 encoded-words (`=?charset?B|Q?text?=`) while strictly
 * preserving all raw decoded Unicode code points for Stage 1 detection.
 */
export function decodeRfc2047HeaderValue(raw: string): string {
  const collapsedAdjacent = raw.replaceAll(
    /(=\?[^?]+\?[bq]\?[^?]*\?=)[ \t]+(?==\?[^?]+\?[bq]\?[^?]*\?=)/giu,
    "$1",
  );
  return collapsedAdjacent.replaceAll(
    /=\?([^?]+)\?([bq])\?([^?]*)\?=/giu,
    (_match, charset: string, encoding: string, text: string) => {
      const bytes =
        encoding.toUpperCase() === "B"
          ? decodeBase64ToBytes(text)
          : decodeQuotedPrintableToBytes(text, true);
      return decodeBytesWithCharset(bytes, charset);
    },
  );
}

export function splitHeaderAndBody(rawText: string): {
  readonly headerSection: string;
  readonly bodySection: string;
} {
  const crlfIndex = rawText.indexOf("\r\n\r\n");
  const lfIndex = rawText.indexOf("\n\n");
  if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex < lfIndex)) {
    return {
      headerSection: rawText.slice(0, crlfIndex),
      bodySection: rawText.slice(crlfIndex + 4),
    };
  }
  if (lfIndex !== -1) {
    return {
      headerSection: rawText.slice(0, lfIndex),
      bodySection: rawText.slice(lfIndex + 2),
    };
  }
  return { headerSection: rawText, bodySection: "" };
}

export function parseHeaderSection(
  headerSection: string,
): Map<string, string[]> {
  const headers = new Map<string, string[]>();
  const unfoldedLines: string[] = [];
  for (const line of headerSection.split(/\r?\n/u)) {
    if (
      (line.startsWith(" ") || line.startsWith("\t")) &&
      unfoldedLines.length > 0
    ) {
      const prev = unfoldedLines.at(-1) ?? "";
      unfoldedLines[unfoldedLines.length - 1] = `${prev} ${line.trim()}`;
    } else if (line.length > 0) {
      unfoldedLines.push(line);
    }
  }
  for (const line of unfoldedLines) {
    const colonIndex = line.indexOf(":");
    if (colonIndex <= 0) {
      continue;
    }
    const name = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();
    const existing = headers.get(name);
    if (existing === undefined) {
      headers.set(name, [value]);
    } else {
      existing.push(value);
    }
  }
  return headers;
}

export function getFirstHeader(
  headers: ParsedHeaders,
  name: string,
): string | null {
  const first = headers.get(name.toLowerCase())?.[0];
  return first === undefined || first.length === 0 ? null : first;
}

function parseContentType(rawHeader: string | null): {
  readonly mimeType: string;
  readonly charset: string;
  readonly boundary: string | null;
} {
  if (rawHeader === null) {
    return { mimeType: "text/plain", charset: "utf8", boundary: null };
  }
  const parts = rawHeader.split(";");
  const mimeType = (parts[0] ?? "text/plain").trim().toLowerCase();
  let charset = "utf8";
  let boundary: string | null = null;
  for (const param of parts.slice(1)) {
    const eqIndex = param.indexOf("=");
    if (eqIndex === -1) {
      continue;
    }
    const key = param.slice(0, eqIndex).trim().toLowerCase();
    const value = param
      .slice(eqIndex + 1)
      .trim()
      .replace(/^"(.*)"$/u, "$1");
    if (key === "charset" && value.length > 0) {
      charset = value;
    } else if (key === "boundary" && value.length > 0) {
      boundary = value;
    }
  }
  return { mimeType, charset, boundary };
}

function decodeBodyTransferEncoding(
  body: string,
  transferEncoding: string | null,
  charset: string,
): string {
  const encoding = transferEncoding?.trim().toLowerCase() ?? "7bit";
  if (encoding === "base64") {
    return decodeBytesWithCharset(decodeBase64ToBytes(body), charset);
  }
  if (encoding === "quoted-printable") {
    return decodeBytesWithCharset(
      decodeQuotedPrintableToBytes(body, false),
      charset,
    );
  }
  return body;
}

function decodeHtmlEntities(html: string): string {
  return html.replaceAll(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/giu,
    (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const cp = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10_ff_ff
          ? String.fromCodePoint(cp)
          : match;
      }
      if (entity.startsWith("#")) {
        const cp = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(cp) && cp >= 0 && cp <= 0x10_ff_ff
          ? String.fromCodePoint(cp)
          : match;
      }
      return NAMED_HTML_ENTITIES[entity.toLowerCase()] ?? match;
    },
  );
}

/** Strips HTML tags while preserving Unicode code points for Stage 1 detection. */
export function stripHtmlToText(html: string): string {
  const cleaned = html
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replaceAll(/<!--[\s\S]*?-->/gu, " ")
    .replaceAll(/<(?:br|hr)\s*\/?>/giu, "\n")
    .replaceAll(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section)>/giu, "\n")
    .replaceAll(/<[^>]+>/gu, " ");
  return decodeHtmlEntities(cleaned);
}

function normalizeExcerptWhitespace(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replaceAll(/[ \t]+/gu, " ")
    .replaceAll(/\n[ \t]+/gu, "\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();
}

function extractMimeTextParts(
  headers: ParsedHeaders,
  body: string,
  depth: number,
): { readonly plainParts: string[]; readonly htmlParts: string[] } {
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  if (depth > 8) {
    return { plainParts, htmlParts };
  }
  const disposition =
    getFirstHeader(headers, "content-disposition")?.toLowerCase() ?? "";
  if (disposition.startsWith("attachment")) {
    return { plainParts, htmlParts };
  }
  const contentType = parseContentType(getFirstHeader(headers, "content-type"));
  const transferEncoding = getFirstHeader(headers, "content-transfer-encoding");
  if (
    contentType.mimeType.startsWith("multipart/") &&
    contentType.boundary !== null
  ) {
    for (const rawSegment of body.split(`--${contentType.boundary}`).slice(1)) {
      if (rawSegment.startsWith("--")) {
        break;
      }
      const { headerSection, bodySection } = splitHeaderAndBody(
        rawSegment.replace(/^\r?\n/u, ""),
      );
      const child = extractMimeTextParts(
        parseHeaderSection(headerSection),
        bodySection,
        depth + 1,
      );
      plainParts.push(...child.plainParts);
      htmlParts.push(...child.htmlParts);
    }
    return { plainParts, htmlParts };
  }
  if (contentType.mimeType === "text/plain") {
    plainParts.push(
      decodeBodyTransferEncoding(body, transferEncoding, contentType.charset),
    );
  } else if (contentType.mimeType === "text/html") {
    htmlParts.push(
      decodeBodyTransferEncoding(body, transferEncoding, contentType.charset),
    );
  }
  return { plainParts, htmlParts };
}

export function buildExcerptText(
  headers: ParsedHeaders,
  bodyText: string,
  maxChars: number,
): string {
  const { plainParts, htmlParts } = extractMimeTextParts(headers, bodyText, 0);
  const combined =
    plainParts.length > 0
      ? plainParts.join("\n\n")
      : htmlParts.length > 0
        ? stripHtmlToText(htmlParts.join("\n\n"))
        : "";
  const cleaned = normalizeExcerptWhitespace(combined);
  return cleaned.length <= maxChars ? cleaned : cleaned.slice(0, maxChars);
}
