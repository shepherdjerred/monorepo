export type ReadResponseStreamOptions = {
  readonly abortController?: AbortController | undefined;
  readonly onExceed?: "throw" | "truncate" | undefined;
  readonly stripNul?: boolean | undefined;
};

type ByteStreamReader = {
  read: () => Promise<{
    readonly done: boolean;
    readonly value?: Uint8Array | undefined;
  }>;
  cancel: () => Promise<unknown>;
  releaseLock: () => void;
};

export async function cancelQuietly(
  action: Promise<unknown> | undefined,
): Promise<void> {
  if (action === undefined) return;
  await action.then(
    () => true,
    () => false,
  );
}

function concatChunks(
  chunks: readonly Uint8Array[],
  totalBytes: number,
): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of chunks) {
    combined.set(part, offset);
    offset += part.byteLength;
  }
  return combined;
}

async function readStreamTruncated(
  reader: ByteStreamReader,
  maxBytes: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let finished = false;
  try {
    while (totalBytes < maxBytes) {
      const chunk = await reader.read();
      if (chunk.done) {
        finished = true;
        break;
      }
      if (chunk.value === undefined) continue;
      const remaining = maxBytes - totalBytes;
      if (chunk.value.byteLength > remaining) {
        chunks.push(chunk.value.subarray(0, remaining));
        totalBytes = maxBytes;
        break;
      }
      chunks.push(chunk.value);
      totalBytes += chunk.value.byteLength;
    }
  } finally {
    if (!finished) await cancelQuietly(reader.cancel());
    reader.releaseLock();
  }
  return concatChunks(chunks, totalBytes);
}

async function readStreamStrict(
  reader: ByteStreamReader,
  maxBytes: number,
  abortController: AbortController | undefined,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value === undefined) continue;
      totalBytes += chunk.value.byteLength;
      if (totalBytes > maxBytes) {
        abortController?.abort();
        await cancelQuietly(reader.cancel());
        throw new Error(
          `Response body exceeded maximum size of ${String(maxBytes)} bytes`,
        );
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return concatChunks(chunks, totalBytes);
}

/**
 * Read a `Response` body up to `maxBytes` UTF-8 bytes.
 * In `"throw"` mode (default), rejects if `Content-Length` or streamed bytes
 * exceed `maxBytes`. In `"truncate"` mode, stops cleanly at `maxBytes` and
 * cancels the remaining stream.
 */
export async function readResponseStreamBounded(
  response: Response,
  maxBytes: number,
  options?: ReadResponseStreamOptions,
): Promise<string> {
  const mode = options?.onExceed ?? "throw";
  if (mode === "throw") {
    const contentLength = response.headers.get("content-length");
    if (contentLength !== null && /^\d+$/u.test(contentLength)) {
      const declaredBytes = Number(contentLength);
      if (declaredBytes > maxBytes) {
        options?.abortController?.abort();
        await cancelQuietly(response.body?.cancel());
        throw new Error(
          `Response Content-Length (${String(declaredBytes)}) exceeds limit of ${String(maxBytes)} bytes`,
        );
      }
    }
  }
  if (response.body === null) return "";

  const reader = response.body.getReader();
  const bytes =
    mode === "truncate"
      ? await readStreamTruncated(reader, maxBytes)
      : await readStreamStrict(reader, maxBytes, options?.abortController);
  const decoded = new TextDecoder("utf-8").decode(bytes);
  return options?.stripNul === true ? decoded.replaceAll("\0", "") : decoded;
}
