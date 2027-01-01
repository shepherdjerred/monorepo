import { Readable } from "node:stream";
import { createS3Client } from "@shepherdjerred/ops-clients/s3/client.ts";

type Request = {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  headers: Record<string, string>;
  body?: unknown;
};
type Reply = { status: number; xml: string };
type Seen = {
  method: string;
  path: string;
  query: string;
  headers: Record<string, string>;
  body: string;
};

/**
 * A real S3 client over a canned HTTP handler, so the adapter is exercised
 * through the SDK's own request building and XML parsing.
 */
export function s3Over(respond: (seen: Seen) => Reply) {
  const requests: Seen[] = [];
  const client = createS3Client({
    endpoint: "http://seaweedfs.test:8333",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: "id", secretAccessKey: "secret" },
    maxAttempts: 1,
    requestHandler: {
      handle(request: Request) {
        const chunks: Buffer[] = [];
        if (
          request.body instanceof Uint8Array ||
          typeof request.body === "string"
        ) {
          chunks.push(Buffer.from(request.body));
        }
        const seen: Seen = {
          method: request.method,
          path: request.path,
          headers: request.headers,
          query: new URLSearchParams(
            Object.entries(request.query ?? {}).flatMap(
              ([key, value]): [string, string][] =>
                typeof value === "string" ? [[key, value]] : [],
            ),
          ).toString(),
          body: Buffer.concat(chunks).toString(),
        };
        requests.push(seen);
        const reply = respond(seen);
        return Promise.resolve({
          response: {
            statusCode: reply.status,
            headers: { "content-type": "application/xml" },
            body: Readable.from([reply.xml]),
          },
        });
      },
      destroy() {
        // Nothing to release: the handler holds no connections.
      },
      updateHttpClientConfig() {
        // The canned handler has no client configuration to update.
      },
      httpHandlerConfigs() {
        return {};
      },
    },
  });
  return { requests, client };
}
