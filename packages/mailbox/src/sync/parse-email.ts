import type { NormalizedEmailMessage } from "@shepherdjerred/mailbox/transport/types.ts";
import {
  decodeBodyByTransferEncoding,
  decodeEncodedWords,
  htmlToText,
} from "./mime-text.ts";

export const MAX_EXCERPT_BYTES = 4096;
/** Cap on the full body text kept for finance mail. */
export const MAX_BODY_TEXT_BYTES = 256 * 1024;

/** Controls PostgreSQL or JSON handle badly, and invisible preheader padding. */
const INVISIBLE_CHARACTERS = /[\u{34F}\p{Cc}\u{AD}\u{200B}\u{200C}\u{FEFF}]/gu;

export type StableKeyInput = {
  readonly gmailMessageId?: string | null;
  readonly rfcMessageId?: string | null;
  readonly contentSha256: string;
};

/**
 * Computes a stable cross-folder message identity key.
 * Precedence: Gmail `X-GM-MSGID` > RFC 5322 `Message-ID` > raw `contentSha256`.
 */
export function computeStableMessageKey(input: StableKeyInput): string {
  const gmailId = input.gmailMessageId?.trim();
  if (gmailId !== undefined && gmailId.length > 0) {
    return `gm:${gmailId}`;
  }
  const rfcId = input.rfcMessageId?.trim();
  if (rfcId !== undefined && rfcId.length > 0) {
    const normalized = rfcId.replaceAll(/^<|>$/gu, "").trim().toLowerCase();
    if (normalized.length > 0) {
      return `rfc:${normalized}`;
    }
  }
  return `sha256:${input.contentSha256.toLowerCase()}`;
}

export function sha256Hex(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return hasher.digest("hex");
}

/**
 * Truncates text cleanly to at most `maxBytes` UTF-8 bytes without splitting
 * multi-byte Unicode codepoints.
 */
export function truncateUtf8Excerpt(
  text: string,
  maxBytes: number = MAX_EXCERPT_BYTES,
): string {
  const normalized = text
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/[ \t\u{A0}]+/gu, " ")
    .replaceAll(INVISIBLE_CHARACTERS, (char) => (char === "\n" ? char : ""))
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();

  const encoder = new TextEncoder();
  const encoded = encoder.encode(normalized);
  if (encoded.byteLength <= maxBytes) {
    return normalized;
  }

  let end = maxBytes;
  while (end > 0 && ((encoded[end] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
  }
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let slice = decoder.decode(encoded.subarray(0, end));
  while (encoder.encode(slice).byteLength > maxBytes && slice.length > 0) {
    slice = slice.slice(0, -1);
  }
  return slice.trimEnd();
}

type ParsedHeaders = Map<string, string[]>;

function parseHeaders(headerBlock: string): ParsedHeaders {
  const headers: ParsedHeaders = new Map();
  const lines = headerBlock.split(/\r?\n/u);
  let currentKey: string | null = null;
  let currentValue = "";

  const commit = () => {
    if (currentKey === null) {
      return;
    }
    const existing = headers.get(currentKey) ?? [];
    existing.push(currentValue.trim());
    headers.set(currentKey, existing);
    currentKey = null;
    currentValue = "";
  };

  for (const line of lines) {
    if (currentKey !== null && /^[ \t]/u.test(line)) {
      currentValue += ` ${line.trim()}`;
      continue;
    }
    commit();
    const colonIndex = line.indexOf(":");
    if (colonIndex <= 0) {
      continue;
    }
    currentKey = line.slice(0, colonIndex).trim().toLowerCase();
    currentValue = line.slice(colonIndex + 1).trim();
  }
  commit();

  return headers;
}

function getFirstHeader(headers: ParsedHeaders, name: string): string | null {
  const values = headers.get(name.toLowerCase());
  const first = values?.[0]?.trim();
  return first !== undefined && first.length > 0 ? first : null;
}

function getJoinedHeader(headers: ParsedHeaders, name: string): string | null {
  const values = headers.get(name.toLowerCase());
  if (values === undefined || values.length === 0) {
    return null;
  }
  const joined = values
    .map((v) => v.trim())
    .filter((v) => v.length > 0)
    .join("\n");
  return joined.length > 0 ? joined : null;
}

function parseAddressList(raw: string | null): string[] {
  if (raw === null) {
    return [];
  }
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function extractBoundary(contentType: string): string | null {
  const match = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/iu.exec(contentType);
  return match?.[1] ?? match?.[2] ?? null;
}

function splitHeaderAndBody(raw: string): {
  readonly headerBlock: string;
  readonly body: string;
} {
  const crlfSplit = raw.indexOf("\r\n\r\n");
  const lfSplit = raw.indexOf("\n\n");
  if (crlfSplit !== -1 && (lfSplit === -1 || crlfSplit < lfSplit)) {
    return {
      headerBlock: raw.slice(0, crlfSplit),
      body: raw.slice(crlfSplit + 4),
    };
  }
  if (lfSplit !== -1) {
    return {
      headerBlock: raw.slice(0, lfSplit),
      body: raw.slice(lfSplit + 2),
    };
  }
  return { headerBlock: raw, body: "" };
}

type TextParts = {
  readonly plain: string | null;
  readonly html: string | null;
};

function nonBlank(text: string | null): string | null {
  return text === null || text.trim().length === 0 ? null : text;
}

function collectMultipartText(body: string, boundary: string): TextParts {
  let plain: string | null = null;
  let html: string | null = null;
  for (const rawPart of body.split(`--${boundary}`).slice(1)) {
    if (rawPart.startsWith("--")) {
      break;
    }
    const part = splitHeaderAndBody(rawPart.replace(/^\r?\n/u, ""));
    const found = collectTextParts(parseHeaders(part.headerBlock), part.body);
    plain ??= nonBlank(found.plain);
    html ??= nonBlank(found.html);
  }
  return { plain, html };
}

/** First plain-text and first HTML part of an entity, both as text. */
function collectTextParts(headers: ParsedHeaders, body: string): TextParts {
  const disposition = getFirstHeader(headers, "content-disposition") ?? "";
  if (/^attachment\b/iu.test(disposition)) {
    return { plain: null, html: null };
  }
  const contentType = getFirstHeader(headers, "content-type") ?? "text/plain";
  const lowerType = contentType.toLowerCase();
  if (lowerType.startsWith("multipart/")) {
    const boundary = extractBoundary(contentType);
    return boundary === null
      ? { plain: null, html: null }
      : collectMultipartText(body, boundary);
  }
  const isHtml = lowerType.startsWith("text/html");
  if (!isHtml && !lowerType.startsWith("text/plain")) {
    return { plain: null, html: null };
  }
  const decoded = decodeBodyByTransferEncoding(
    body,
    getFirstHeader(headers, "content-transfer-encoding"),
    contentType,
  );
  return isHtml
    ? { plain: null, html: htmlToText(decoded) }
    : { plain: decoded, html: null };
}

/** Not part of a dotted date or a version, such as 12.30.2026 or v2.10. */
const MONEY_AMOUNT = /(?<![\w.])\d[\d,]*\.\d{2}(?!\w|\.\d)/u;

/**
 * Text for the excerpt and for the full body. Both prefer the plain-text part;
 * the full body takes the HTML part when only that one holds amounts, because
 * some senders put "view this in a browser" in the plain part. Without a text
 * part the full body is empty, and only the excerpt shows the raw content.
 */
function selectTexts(
  headers: ParsedHeaders,
  body: string,
): { readonly excerpt: string; readonly full: string } {
  const { plain, html } = collectTextParts(headers, body);
  const excerpt =
    plain ??
    html ??
    decodeBodyByTransferEncoding(
      body,
      getFirstHeader(headers, "content-transfer-encoding"),
      "",
    );
  const text = plain ?? html ?? "";
  const htmlHoldsAmounts =
    html !== null && MONEY_AMOUNT.test(html) && !MONEY_AMOUNT.test(text);
  return { excerpt, full: htmlHoldsAmounts ? html : text };
}

export type ParseRawEmailOptions = {
  readonly gmailMessageId?: string | null | undefined;
  readonly fallbackReceivedAt?: Date | undefined;
  readonly maxExcerptBytes?: number | undefined;
};

/**
 * Parses raw RFC 5322 `.eml` bytes into a `NormalizedEmailMessage`,
 * preserving spam-signal headers and bounding the excerpt to <= 4 KB and the
 * full body text to <= 256 KB.
 */
export function parseRawEmail(
  rawBytes: Uint8Array,
  options: ParseRawEmailOptions = {},
): NormalizedEmailMessage {
  const contentSha256 = sha256Hex(rawBytes);
  const rawText = new TextDecoder("utf-8", { fatal: false }).decode(rawBytes);
  const { headerBlock, body } = splitHeaderAndBody(rawText);
  const headers = parseHeaders(headerBlock);

  const rfcMessageId = getFirstHeader(headers, "message-id");
  const gmailMessageId =
    options.gmailMessageId ?? getFirstHeader(headers, "x-gm-msgid");
  const stableKey = computeStableMessageKey({
    gmailMessageId,
    rfcMessageId,
    contentSha256,
  });

  const dateHeader = getFirstHeader(headers, "date");
  const parsedDate = dateHeader === null ? undefined : new Date(dateHeader);
  const receivedAt =
    parsedDate !== undefined && !Number.isNaN(parsedDate.getTime())
      ? parsedDate
      : (options.fallbackReceivedAt ?? new Date(0));

  const xSpamHeaders: Record<string, string[]> = {};
  for (const [key, values] of headers.entries()) {
    if (key.startsWith("x-spam-")) {
      xSpamHeaders[key] = [...values];
    }
  }

  const texts = selectTexts(headers, body);
  const excerptText = truncateUtf8Excerpt(
    texts.excerpt,
    options.maxExcerptBytes ?? MAX_EXCERPT_BYTES,
  );

  return {
    stableKey,
    rfcMessageId,
    gmailMessageId,
    subject: decodeEncodedWords(
      getFirstHeader(headers, "subject") ?? "(no subject)",
    ).replaceAll(/\p{Cc}+/gu, " "),
    fromAddress: getFirstHeader(headers, "from") ?? "",
    toAddresses: parseAddressList(getFirstHeader(headers, "to")),
    receivedAt,
    excerptText,
    replyTo: getFirstHeader(headers, "reply-to"),
    returnPath: getFirstHeader(headers, "return-path"),
    deliveredTo: getFirstHeader(headers, "delivered-to"),
    inReplyTo: getFirstHeader(headers, "in-reply-to"),
    referencesHeader: getJoinedHeader(headers, "references"),
    authenticationResults: getJoinedHeader(headers, "authentication-results"),
    listUnsubscribe: getFirstHeader(headers, "list-unsubscribe"),
    listId: getFirstHeader(headers, "list-id"),
    xSpamHeaders,
    contentSha256,
    bodyText: truncateUtf8Excerpt(texts.full, MAX_BODY_TEXT_BYTES),
  };
}
