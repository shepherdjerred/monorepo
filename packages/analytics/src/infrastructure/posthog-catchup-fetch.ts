import { gunzipSync } from "node:zlib";
import {
  CompletedExportSchema,
  type PosthogExportReceipt,
} from "./posthog-catchup-export.ts";
import type { CatchupRange } from "./posthog-catchup.ts";

const API = "https://us.posthog.com";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MAX_EXPORT_BYTES = 200 * 1024 * 1024;
export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

async function checkedFetch(
  fetchFn: FetchLike,
  input: string | URL,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetchFn(input, init);
  } catch {
    throw new Error("PostHog export request failed");
  }
}

async function boundedBody(
  response: Response,
  limit: number,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error("export file has no body");
  const chunks: Uint8Array[] = [];
  let count = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      count += part.value.byteLength;
      if (count > limit) throw new Error("export exceeds size limit");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
  }
  const all = new Uint8Array(count);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

function checkedSignedUrl(location: string | null): URL {
  if (location === null)
    throw new Error("PostHog export redirect missing location");
  let url: URL;
  try {
    url = new URL(location);
  } catch {
    throw new Error("invalid PostHog export redirect");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".amazonaws.com") ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  )
    throw new Error("unsupported PostHog export redirect");
  return url;
}

async function downloadPart(options: {
  readonly fetchFn: FetchLike;
  readonly endpoint: string;
  readonly id: string;
  readonly headers: HeadersInit;
  readonly limit: number;
  readonly signal: AbortSignal;
}): Promise<Uint8Array> {
  const download = await checkedFetch(
    options.fetchFn,
    `${options.endpoint}download/${options.id}/`,
    { headers: options.headers, redirect: "manual", signal: options.signal },
  );
  if (download.status !== 302)
    throw new Error(
      `PostHog export redirect failed with HTTP ${String(download.status)}`,
    );
  const url = checkedSignedUrl(download.headers.get("location"));
  // Never forward the PostHog key or print a temporary signed URL.
  const file = await checkedFetch(options.fetchFn, url, {
    redirect: "error",
    credentials: "omit",
    signal: options.signal,
  });
  if (!file.ok)
    throw new Error(
      `PostHog export file failed with HTTP ${String(file.status)}`,
    );
  let bytes = await boundedBody(file, options.limit);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = gunzipSync(bytes, { maxOutputLength: options.limit });
    } catch {
      throw new Error("invalid or oversized gzip export");
    }
  }
  return bytes;
}

/**
 * Fetch status and every file from an existing export. This verifies the API
 * response and file set, but PostHog's status endpoint does not expose model,
 * filters, or requested interval. The caller must prove those independently.
 */
type ExportOptions = {
  readonly runId: string;
  readonly projectId: number;
  readonly apiKey: string;
  readonly range: CatchupRange;
  readonly fetchFn?: FetchLike;
};
type DownloadedExport = {
  readonly receipt: PosthogExportReceipt;
  readonly parts: readonly {
    readonly id: string;
    readonly bytes: Uint8Array;
  }[];
};

async function downloadExport(
  options: ExportOptions,
  signal: AbortSignal,
): Promise<DownloadedExport> {
  if (
    !UUID.test(options.runId) ||
    !Number.isSafeInteger(options.projectId) ||
    options.projectId <= 0 ||
    options.apiKey.trim() === ""
  )
    throw new Error("invalid PostHog export request");
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = `${API}/api/projects/${String(options.projectId)}/file_download_batch_exports/${options.runId}/`;
  const headers = { Authorization: `Bearer ${options.apiKey}` };
  const response = await checkedFetch(fetchFn, endpoint, {
    headers,
    redirect: "error",
    signal,
  });
  if (!response.ok)
    throw new Error(
      `PostHog export status failed with HTTP ${String(response.status)}`,
    );
  const status = CompletedExportSchema.parse(await response.json());
  if (new Set(status.files).size !== status.files.length)
    throw new Error("invalid completed PostHog export status");
  const parts: { id: string; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const id of status.files) {
    const bytes = await downloadPart({
      fetchFn,
      endpoint,
      id,
      headers,
      limit: MAX_EXPORT_BYTES - total,
      signal,
    });
    total += bytes.byteLength;
    parts.push({ id, bytes });
  }
  return {
    receipt: { id: options.runId, range: options.range, status },
    parts,
  };
}

export async function fetchPosthogCompletedExport(
  options: ExportOptions & { readonly timeoutMs?: number },
): Promise<DownloadedExport> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)
    throw new Error("invalid export deadline");
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("PostHog export deadline exceeded"));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      downloadExport(options, controller.signal),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
