import type { ObjectStore } from "#infrastructure/object-store.ts";
import { logEvent, reportError } from "#infrastructure/log.ts";
import { ArtifactsError } from "./errors.ts";

export type BlobOutcome = { status: "stored" } | { status: "exists" };

async function deleteQuietly(store: ObjectStore, key: string) {
  try {
    await store.delete(key);
  } catch (error) {
    reportError(error, "artifacts_orphan_object_cleanup_failed");
  }
}

export type BlobSink = {
  /** Named in failure logs; never a content token. */
  uploadId: string;
  store: ObjectStore;
  /** False when another upload recorded the same digest first. */
  recordBlob: (sha256: string, key: string, size: number) => Promise<boolean>;
  onBytes: (bytes: number) => void;
  /** Optional content validator invoked with decoded UTF-8 text after hash verification. */
  validateText?: ((text: string) => void) | undefined;
};

function decodeChunk(
  decoder: TextDecoder | null,
  parts: string[],
  chunk: Uint8Array,
): void {
  if (decoder !== null) parts.push(decoder.decode(chunk, { stream: true }));
}

/**
 * Streams one blob into the object store, counting bytes and hashing as they
 * pass. A digest or size mismatch deletes the object and fails with 422. So
 * does any other failure; and losing the race to record the same digest
 * deletes this upload's object quietly: the winner's stays.
 */
export async function receiveBlob(
  sink: BlobSink,
  body: ReadableStream<Uint8Array> | null,
  sha256: string,
  declaredSize: number,
): Promise<BlobOutcome> {
  const key = `objects/${crypto.randomUUID()}`;
  const writer = sink.store.openWriter(key);
  const hasher = new Bun.CryptoHasher("sha256");
  const decoder = sink.validateText === undefined ? null : new TextDecoder();
  const textParts: string[] = [];
  let received = 0;
  try {
    for await (const chunk of body ?? []) {
      received += chunk.byteLength;
      if (received > declaredSize) break;
      hasher.update(chunk);
      decodeChunk(decoder, textParts, chunk);
      await writer.write(chunk);
    }
    await writer.end();
    if (received !== declaredSize || hasher.digest("hex") !== sha256)
      throw new ArtifactsError(
        "UNPROCESSABLE_CONTENT",
        "The body does not match the declared size and sha256",
      );
    if (decoder !== null && sink.validateText !== undefined) {
      textParts.push(decoder.decode());
      sink.validateText(textParts.join(""));
    }
    sink.onBytes(received);
    if (await sink.recordBlob(sha256, key, received))
      return { status: "stored" };
    await sink.store.delete(key);
    return { status: "exists" };
  } catch (error) {
    // The object may be partial or lost the race; either way it is ours to remove.
    const fields = { uploadId: sink.uploadId, sha256, received, declaredSize };
    if (error instanceof ArtifactsError)
      logEvent("artifacts_blob_upload_rejected", {
        ...fields,
        code: error.code,
      });
    else reportError(error, "artifacts_blob_upload_failed", fields);
    await deleteQuietly(sink.store, key);
    throw error;
  }
}
