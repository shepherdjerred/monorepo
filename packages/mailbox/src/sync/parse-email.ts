import type { NormalizedEmailMessage } from "@shepherdjerred/mailbox/transport/types.ts";

export const MAX_EXCERPT_BYTES = 4096;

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
    .replaceAll(/[ \t]+/gu, " ")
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

function decodeQuotedPrintable(input: string): string {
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
  return new TextDecoder("utf-8", { fatal: false }).decode(
    new Uint8Array(bytes),
  );
}

function decodeBodyByTransferEncoding(
  body: string,
  transferEncoding: string | null,
): string {
  const encoding = transferEncoding?.trim().toLowerCase() ?? "";
  if (encoding === "base64") {
    const cleaned = body.replaceAll(/\s+/gu, "");
    return Buffer.from(cleaned, "base64").toString("utf8");
  }
  if (encoding === "quoted-printable") {
    return decodeQuotedPrintable(body);
  }
  return body;
}

function stripHtmlTags(html: string): string {
  return html
    .replaceAll(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ")
    .replaceAll(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/&nbsp;/giu, " ")
    .replaceAll(/&amp;/giu, "&")
    .replaceAll(/&lt;/giu, "<")
    .replaceAll(/&gt;/giu, ">")
    .replaceAll(/&quot;/giu, '"');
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

function extractPlainTextFromMultipart(
  body: string,
  boundary: string,
): string | null {
  const delimiter = `--${boundary}`;
  const rawParts = body.split(delimiter).slice(1);
  let htmlFallback: string | null = null;

  for (const rawPart of rawParts) {
    if (rawPart.startsWith("--")) {
      break;
    }
    const partSplit = splitHeaderAndBody(rawPart.replace(/^\r?\n/u, ""));
    const partHeaders = parseHeaders(partSplit.headerBlock);
    const partType = (
      getFirstHeader(partHeaders, "content-type") ?? "text/plain"
    ).toLowerCase();

    if (partType.startsWith("multipart/")) {
      const nested = extractPlainTextFromEntity(partHeaders, partSplit.body);
      if (nested.length > 0) {
        return nested;
      }
      continue;
    }
    if (partType.startsWith("text/plain")) {
      return decodeBodyByTransferEncoding(
        partSplit.body,
        getFirstHeader(partHeaders, "content-transfer-encoding"),
      );
    }
    if (htmlFallback === null && partType.startsWith("text/html")) {
      const decodedHtml = decodeBodyByTransferEncoding(
        partSplit.body,
        getFirstHeader(partHeaders, "content-transfer-encoding"),
      );
      htmlFallback = stripHtmlTags(decodedHtml);
    }
  }

  return htmlFallback;
}

function extractPlainTextFromEntity(
  headers: ParsedHeaders,
  body: string,
): string {
  const contentType = getFirstHeader(headers, "content-type") ?? "text/plain";
  const lowerType = contentType.toLowerCase();

  if (lowerType.startsWith("multipart/")) {
    const boundary = extractBoundary(contentType);
    if (boundary !== null) {
      const extracted = extractPlainTextFromMultipart(body, boundary);
      if (extracted !== null) {
        return extracted;
      }
    }
  }

  const decoded = decodeBodyByTransferEncoding(
    body,
    getFirstHeader(headers, "content-transfer-encoding"),
  );
  return lowerType.startsWith("text/html") ? stripHtmlTags(decoded) : decoded;
}

export type ParseRawEmailOptions = {
  readonly gmailMessageId?: string | null | undefined;
  readonly fallbackReceivedAt?: Date | undefined;
  readonly maxExcerptBytes?: number | undefined;
};

/**
 * Parses raw RFC 5322 `.eml` bytes into a `NormalizedEmailMessage`,
 * preserving spam-signal headers and bounding the plain-text excerpt to <= 4 KB.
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

  const plainText = extractPlainTextFromEntity(headers, body);
  const excerptText = truncateUtf8Excerpt(
    plainText,
    options.maxExcerptBytes ?? MAX_EXCERPT_BYTES,
  );

  return {
    stableKey,
    rfcMessageId,
    gmailMessageId,
    subject: getFirstHeader(headers, "subject") ?? "(no subject)",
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
  };
}
