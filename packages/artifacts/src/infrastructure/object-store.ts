import { S3Client } from "bun";
import type { Metrics } from "./metrics.ts";
import type { Bootstrap } from "./bootstrap.ts";

export const PART_SIZE = 8 * 1024 * 1024;
export const QUEUE_SIZE = 2;

export type StoredObject = { key: string; lastModified: Date };

export type MultipartUpload = {
  key: string;
  uploadId: string;
  initiated: Date;
};

export type MultipartUploadCursor = {
  keyMarker: string;
  uploadIdMarker: string;
};

export type MultipartUploadPage = {
  uploads: MultipartUpload[];
  truncated: boolean;
  nextCursor: MultipartUploadCursor | null;
};

/** Streams bytes into one object; `end` completes the upload. */
export type ObjectWriter = {
  write: (chunk: Uint8Array) => Promise<void>;
  end: () => Promise<void>;
};

/**
 * The object store port. `read` and `readRange` are for the content host
 * alone: the app host never streams object bytes (a test enforces it).
 */
export type ObjectStore = {
  read: (key: string) => ReadableStream<Uint8Array>;
  /** Bytes `start` through `end`, both inclusive. */
  readRange: (
    key: string,
    start: number,
    end: number,
  ) => ReadableStream<Uint8Array>;
  openWriter: (key: string) => ObjectWriter;
  delete: (key: string) => Promise<void>;
  /** One page of keys under `prefix`, in key order, after `startAfter`. */
  list: (
    prefix: string,
    startAfter: string | null,
    limit: number,
  ) => Promise<{ objects: StoredObject[]; truncated: boolean }>;
  exists: (key: string) => Promise<boolean>;
  /** One page of incomplete multipart uploads under `prefix`. */
  listMultipartUploads: (
    prefix: string,
    cursor: MultipartUploadCursor | null,
    limit: number,
  ) => Promise<MultipartUploadPage>;
  /** Aborts one incomplete multipart upload and frees its parts. */
  abortMultipartUpload: (key: string, uploadId: string) => Promise<void>;
};

export type ObjectStoreOptions = {
  fetch?: (request: Request) => Promise<Response>;
  now?: () => Date;
};

const EMPTY_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function sha256Hex(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function hmacSha256(key: Uint8Array | string, value: string): Uint8Array {
  return new Bun.CryptoHasher("sha256", key).update(value).digest();
}

function hmacSha256Hex(key: Uint8Array | string, value: string): string {
  return new Bun.CryptoHasher("sha256", key).update(value).digest("hex");
}

const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** RFC 3986 URI encoding required by AWS SigV4. */
function awsUriEncode(value: string): string {
  return encodeURIComponent(value).replaceAll(
    /[!'()*]/gu,
    (ch) => `%${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}`,
  );
}

function decodeXml(text: string): string {
  return text.replaceAll(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/gu,
    (
      match,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined,
    ) => {
      if (hex !== undefined)
        return String.fromCodePoint(Number.parseInt(hex, 16));
      if (dec !== undefined)
        return String.fromCodePoint(Number.parseInt(dec, 10));
      if (named !== undefined) return XML_ENTITIES[named] ?? match;
      return match;
    },
  );
}

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(
    `<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`,
    "u",
  ).exec(xml);
  return match?.[1] === undefined ? null : decodeXml(match[1]);
}

function parseMultipartUploadBlock(block: string): MultipartUpload | null {
  const key = xmlTag(block, "Key");
  const uploadId = xmlTag(block, "UploadId");
  const initiatedRaw = xmlTag(block, "Initiated");
  if (key === null || uploadId === null || initiatedRaw === null) return null;
  const initiated = new Date(initiatedRaw);
  return Number.isNaN(initiated.getTime())
    ? null
    : { key, uploadId, initiated };
}

function nonEmptyOr(
  value: string | null,
  fallback: string | undefined,
): string | null {
  return value !== null && value !== "" ? value : (fallback ?? null);
}

/** Parses S3's `ListMultipartUploadsResult` XML response. */
export function parseListMultipartUploadsXml(xml: string): MultipartUploadPage {
  const uploads: MultipartUpload[] = [];
  for (const match of xml.matchAll(
    /<Upload(?:\s[^>]*)?>([\s\S]*?)<\/Upload>/gu,
  )) {
    const upload = parseMultipartUploadBlock(match[1] ?? "");
    if (upload !== null) uploads.push(upload);
  }
  const withoutUploads = xml.replaceAll(
    /<Upload(?:\s[^>]*)?>[\s\S]*?<\/Upload>/gu,
    "",
  );
  const truncated =
    xmlTag(withoutUploads, "IsTruncated")?.trim().toLowerCase() === "true";
  const last = uploads.at(-1);
  const keyMarker = nonEmptyOr(
    xmlTag(withoutUploads, "NextKeyMarker"),
    last?.key,
  );
  const uploadIdMarker = nonEmptyOr(
    xmlTag(withoutUploads, "NextUploadIdMarker"),
    last?.uploadId,
  );
  const nextCursor =
    truncated && keyMarker !== null && uploadIdMarker !== null
      ? { keyMarker, uploadIdMarker }
      : null;
  return { uploads, truncated, nextCursor };
}

type S3SignConfig = Pick<
  Bootstrap,
  | "S3_ENDPOINT"
  | "S3_BUCKET"
  | "S3_REGION"
  | "AWS_ACCESS_KEY_ID"
  | "AWS_SECRET_ACCESS_KEY"
>;

/** Builds a path-style SigV4-signed S3 request with an empty body. */
export function signS3Request(
  config: S3SignConfig,
  input: {
    method: "GET" | "DELETE";
    key: string | null;
    query: readonly (readonly [string, string])[];
    now?: Date;
  },
): Request {
  const endpoint = new URL(config.S3_ENDPOINT);
  const basePath = endpoint.pathname.replace(/\/+$/u, "");
  const keyPath =
    input.key === null
      ? ""
      : `/${input.key
          .split("/")
          .map((segment) => awsUriEncode(segment))
          .join("/")}`;
  const canonicalPath = `${basePath}/${awsUriEncode(config.S3_BUCKET)}${keyPath}`;
  const canonicalQuery = input.query
    .map(([name, value]) => [awsUriEncode(name), awsUriEncode(value)] as const)
    .toSorted(([aName, aVal], [bName, bVal]) =>
      aName === bName
        ? aVal < bVal
          ? -1
          : aVal > bVal
            ? 1
            : 0
        : aName < bName
          ? -1
          : 1,
    )
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const url = `${endpoint.origin}${canonicalPath}${canonicalQuery === "" ? "" : `?${canonicalQuery}`}`;
  const amzDate = (input.now ?? new Date())
    .toISOString()
    .replaceAll(/[:-]|\.\d{3}/gu, "");
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeaders = `host:${endpoint.host}\nx-amz-content-sha256:${EMPTY_SHA256}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
  const canonicalRequest = [
    input.method,
    canonicalPath,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    EMPTY_SHA256,
  ].join("\n");
  const credentialScope = `${dateStamp}/${config.S3_REGION}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signingKey = hmacSha256(
    hmacSha256(
      hmacSha256(
        hmacSha256(`AWS4${config.AWS_SECRET_ACCESS_KEY}`, dateStamp),
        config.S3_REGION,
      ),
      "s3",
    ),
    "aws4_request",
  );
  const signature = hmacSha256Hex(signingKey, stringToSign);
  const authorization = `AWS4-HMAC-SHA256 Credential=${config.AWS_ACCESS_KEY_ID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return new Request(url, {
    method: input.method,
    headers: {
      host: endpoint.host,
      "x-amz-content-sha256": EMPTY_SHA256,
      "x-amz-date": amzDate,
      Authorization: authorization,
    },
  });
}

/**
 * Bun's S3 client. Bytes always leave through `stream()` or
 * `slice().stream()`: handing an `S3File` to `new Response` makes Bun answer
 * with a redirect to a presigned URL, which would leak the bucket.
 */
export function createObjectStore(
  config: Bootstrap,
  options: ObjectStoreOptions = {},
): ObjectStore {
  const client = new S3Client({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    accessKeyId: config.AWS_ACCESS_KEY_ID,
    secretAccessKey: config.AWS_SECRET_ACCESS_KEY,
  });
  const doFetch =
    options.fetch ??
    ((request: Request) =>
      fetch(request, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
      }));
  const now = options.now ?? (() => new Date());
  return {
    read: (key) => client.file(key).stream(),
    readRange: (key, start, end) =>
      client
        .file(key)
        .slice(start, end + 1)
        .stream(),
    openWriter: (key) => {
      const file = client.file(key);
      // Created on the first chunk so an empty object is written plainly.
      let sink: ReturnType<typeof file.writer> | undefined;
      return {
        write: async (chunk) => {
          sink ??= file.writer({ partSize: PART_SIZE, queueSize: QUEUE_SIZE });
          await sink.write(chunk);
        },
        end: async () => {
          await (sink === undefined ? file.write("") : sink.end());
        },
      };
    },
    delete: async (key) => {
      await client.file(key).delete();
    },
    list: async (prefix, startAfter, limit) => {
      const page = await client.list({
        prefix,
        maxKeys: limit,
        ...(startAfter === null ? {} : { startAfter }),
      });
      return {
        objects: (page.contents ?? []).map((entry) => ({
          key: entry.key,
          lastModified: new Date(entry.lastModified ?? 0),
        })),
        truncated: page.isTruncated ?? false,
      };
    },
    exists: (key) => client.file(key).exists(),
    listMultipartUploads: async (prefix, cursor, limit) => {
      const query: [string, string][] = [
        ["uploads", ""],
        ["max-uploads", String(limit)],
      ];
      if (prefix !== "") query.push(["prefix", prefix]);
      if (cursor !== null) {
        query.push(["key-marker", cursor.keyMarker]);
        query.push(["upload-id-marker", cursor.uploadIdMarker]);
      }
      const response = await doFetch(
        signS3Request(config, { method: "GET", key: null, query, now: now() }),
      );
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `S3 ListMultipartUploads failed (HTTP ${String(response.status)}): ${body.slice(0, 200)}`,
        );
      }
      return parseListMultipartUploadsXml(await response.text());
    },
    abortMultipartUpload: async (key, uploadId) => {
      const response = await doFetch(
        signS3Request(config, {
          method: "DELETE",
          key,
          query: [["uploadId", uploadId]],
          now: now(),
        }),
      );
      // 404 (NoSuchUpload) means the upload already completed or was aborted.
      if (!response.ok && response.status !== 404) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `S3 AbortMultipartUpload failed (HTTP ${String(response.status)}): ${body.slice(0, 200)}`,
        );
      }
    },
  };
}

/** Counts failures by operation without changing behavior. */
export function meterObjectStore(
  store: ObjectStore,
  metrics: Metrics,
): ObjectStore {
  const counted = async <T>(op: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      metrics.s3Error(op);
      throw error;
    }
  };
  return {
    read: store.read,
    readRange: store.readRange,
    openWriter: (key) => {
      const writer = store.openWriter(key);
      return {
        write: (chunk) => counted("write", () => writer.write(chunk)),
        end: () => counted("write", () => writer.end()),
      };
    },
    delete: (key) => counted("delete", () => store.delete(key)),
    list: (prefix, startAfter, limit) =>
      counted("list", () => store.list(prefix, startAfter, limit)),
    exists: (key) => counted("head", () => store.exists(key)),
    listMultipartUploads: (prefix, cursor, limit) =>
      counted("list_multipart", () =>
        store.listMultipartUploads(prefix, cursor, limit),
      ),
    abortMultipartUpload: (key, uploadId) =>
      counted("abort_multipart", () =>
        store.abortMultipartUpload(key, uploadId),
      ),
  };
}
