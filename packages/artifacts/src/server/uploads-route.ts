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
import { receiveBlob } from "#application/upload-blob.ts";

const JSON_LIMIT = 1024 * 1024;

/** The app host's routes: the console's variables plus who is calling. */
export type AppHostEnv = {
  Bindings: ConsoleEnv<{ caller: Caller }>["Bindings"];
  Variables: ConsoleEnv<{ caller: Caller }>["Variables"];
};

type UploadsOptions = { services: Services; store: ObjectStore };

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
