import { Readable } from "node:stream";
import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  type GetObjectCommand,
} from "@aws-sdk/client-s3";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import type { CorpusStore } from "#activities/discord-archive/discord-archive-store.ts";

function s3Error(
  name: string,
  httpStatusCode: number,
  key: string,
): S3ServiceException {
  return new S3ServiceException({
    name,
    $fault: "client",
    $metadata: { httpStatusCode },
    message: key,
  });
}

/**
 * An in-memory S3 for Discord Archive tests. It enforces only the conditional
 * writes (`IfNoneMatch: "*"` and `IfMatch`) the mutable pointers rely on; the
 * helpers under test do their own immutability and checksum checks.
 */
export function memoryStore(guild = "tsmc") {
  const objects = new Map<string, Uint8Array>();
  const puts: string[] = [];
  const client = new S3Client({ region: "us-east-1" });
  const handle = (
    command: GetObjectCommand | HeadObjectCommand | PutObjectCommand,
  ) => {
    const key = command.input.Key;
    if (key === undefined) throw new Error("missing key");
    if (command instanceof PutObjectCommand) {
      if (!(command.input.Body instanceof Uint8Array)) {
        throw new TypeError("expected a byte body");
      }
      const existing = objects.get(key);
      if (existing !== undefined && command.input.IfNoneMatch === "*") {
        throw s3Error("PreconditionFailed", 412, key);
      }
      const expectedEtag = command.input.IfMatch;
      if (
        expectedEtag !== undefined &&
        expectedEtag !== `"${sha256(existing ?? new Uint8Array())}"`
      ) {
        throw s3Error("PreconditionFailed", 412, key);
      }
      puts.push(key);
      objects.set(key, command.input.Body);
      return { $metadata: {}, ETag: `"${sha256(command.input.Body)}"` };
    }
    const stored = objects.get(key);
    if (stored === undefined) throw s3Error("NotFound", 404, key);
    if (command instanceof HeadObjectCommand) {
      return { $metadata: {}, ETag: `"${sha256(stored)}"` };
    }
    return {
      $metadata: {},
      Body: Object.assign(Readable.from([stored]), {
        transformToByteArray: () => Promise.resolve(stored),
      }),
    };
  };
  Object.defineProperty(client, "send", {
    // Thrown S3 errors surface as rejections, as the real client's do.
    value: (command: GetObjectCommand | HeadObjectCommand | PutObjectCommand) =>
      new Promise((resolve) => {
        resolve(handle(command));
      }),
  });
  const store: CorpusStore = {
    name: "seaweedfs",
    guild,
    bucket: "test",
    client,
  };
  return { store, objects, puts };
}
