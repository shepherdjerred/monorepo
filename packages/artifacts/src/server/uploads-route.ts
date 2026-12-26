import type { ConsoleEnv } from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { CreateUploadRequestSchema, Sha256Schema } from "#shared/contract.ts";
import {
  formatDecisionValidationError,
  isMarkdownFile,
  validateMarkdownDecisionBlocks,
} from "#shared/decision-markdown.ts";
import { ArtifactsError } from "#application/errors.ts";
import type { Services } from "#application/services.ts";
import type { Caller } from "#application/types.ts";
import type { ObjectStore } from "#infrastructure/object-store.ts";
import { logEvent, reportError } from "#infrastructure/log.ts";

const JSON_LIMIT = 1024 * 1024;

/** The app host's routes: the console's variables plus who is calling. */
export type AppHostEnv = {
  Bindings: ConsoleEnv["Bindings"];
  Variables: ConsoleEnv["Variables"] & { caller: Caller };
};

type UploadsOptions = { services: Services; store: ObjectStore };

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
    if (body !== null)
      for await (const chunk of body) {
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

function createMarkdownDecisionValidator(
  files: readonly { path: string; sha256: string; mediaType: string }[],
  sha256: string,
): ((text: string) => void) | undefined {
  const markdownFile = files.find(
    (entry) =>
      entry.sha256 === sha256 && isMarkdownFile(entry.path, entry.mediaType),
  );
  if (markdownFile === undefined) return undefined;
  return (text: string) => {
    const errors = validateMarkdownDecisionBlocks(text);
    if (errors.length === 0) return;
    throw new ArtifactsError(
      "BAD_REQUEST",
      formatDecisionValidationError(markdownFile.path, errors),
      {
        filePath: markdownFile.path,
        decisionErrors: errors,
      },
    );
  };
}

/** `POST /api/uploads`, `PUT /api/uploads/:id/blobs/:sha256`, `POST /api/uploads/:id/commit`. */
export function registerUploadRoutes(
  app: Hono<AppHostEnv>,
  options: UploadsOptions,
) {
  const { services } = options;
  app.post("/api/uploads", bodyLimit({ maxSize: JSON_LIMIT }), async (c) => {
    const request = CreateUploadRequestSchema.parse(await c.req.json());
    return c.json(
      await services.uploads.create(
        request,
        c.get("caller"),
        c.get("requestId"),
      ),
    );
  });

  app.put("/api/uploads/:id/blobs/:sha256", async (c) => {
    const sha256 = Sha256Schema.safeParse(c.req.param("sha256"));
    if (!sha256.success)
      throw new ArtifactsError(
        "BAD_REQUEST",
        "sha256 must be 64 lowercase hex characters",
      );
    const { session, size } = await services.uploads.sessionForBlob(
      c.req.param("id"),
      sha256.data,
    );
    if (await services.uploads.blobExists(sha256.data))
      return c.json({ status: "exists" });
    const length = c.req.header("Content-Length");
    if (length !== undefined && Number(length) !== size)
      throw new ArtifactsError(
        "UNPROCESSABLE_CONTENT",
        "Content-Length does not match the manifest",
      );
    return c.json(
      await receiveBlob(
        {
          uploadId: c.req.param("id"),
          store: options.store,
          recordBlob: (digest, key, bytes) =>
            services.uploads.recordBlob(digest, key, bytes),
          onBytes: (bytes) => {
            services.deps.metrics.uploadBytes(bytes);
          },
          validateText: createMarkdownDecisionValidator(
            session.files,
            sha256.data,
          ),
        },
        c.req.raw.body,
        sha256.data,
        size,
      ),
    );
  });

  app.post(
    "/api/uploads/:id/commit",
    bodyLimit({ maxSize: JSON_LIMIT }),
    async (c) =>
      c.json(
        await services.uploads.commit(
          c.req.param("id"),
          c.get("caller"),
          c.get("requestId"),
        ),
      ),
  );
}
