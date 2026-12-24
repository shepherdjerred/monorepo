import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";
import { SEAWEEDFS_ENDPOINT } from "../seaweedfs.ts";
import { CI_HANDOFF_REGION } from "./ci-handoff.ts";
import {
  discardBody,
  receiveResponse,
  s3ResponseFailure,
} from "./test-engine/failure.ts";

export const TEST_ENGINE_S3_BUCKET = "test-engine";
const S3_PUT_TIMEOUT_MS = 10_000;

export type TestEngineFetch = (
  input: Request | string,
  init?: RequestInit,
) => Promise<Response>;

export type TestEngineS3Config = {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
};

export function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

export function resolveS3Config(
  env: Readonly<Record<string, string | undefined>>,
): TestEngineS3Config | undefined {
  const hasIngestUrl = nonEmpty(env["TEST_ENGINE_INGEST_URL"]) !== undefined;
  const accessKeyId =
    nonEmpty(env["TEST_ENGINE_S3_ACCESS_KEY_ID"]) ??
    (hasIngestUrl
      ? nonEmpty(env["SEAWEEDFS_HANDOFF_ACCESS_KEY_ID"])
      : undefined);
  const secretAccessKey =
    nonEmpty(env["TEST_ENGINE_S3_SECRET_ACCESS_KEY"]) ??
    (hasIngestUrl
      ? nonEmpty(env["SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY"])
      : undefined);

  if (accessKeyId === undefined || secretAccessKey === undefined) {
    return undefined;
  }

  return {
    accessKeyId,
    secretAccessKey,
    endpoint: nonEmpty(env["TEST_ENGINE_S3_ENDPOINT"]) ?? SEAWEEDFS_ENDPOINT,
    bucket: nonEmpty(env["TEST_ENGINE_S3_BUCKET"]) ?? TEST_ENGINE_S3_BUCKET,
    region: nonEmpty(env["TEST_ENGINE_S3_REGION"]) ?? CI_HANDOFF_REGION,
  };
}

export async function putS3Object(input: {
  readonly config: TestEngineS3Config;
  readonly key: string;
  readonly body: string | Uint8Array;
  readonly contentType: string;
  readonly fetchImpl: TestEngineFetch;
}): Promise<void> {
  const request = createSignedS3Request(
    {
      accessKeyId: input.config.accessKeyId,
      secretAccessKey: input.config.secretAccessKey,
      endpoint: input.config.endpoint,
      bucket: input.config.bucket,
      region: input.config.region,
      forcePathStyle: true,
    },
    {
      method: "PUT",
      key: input.key,
      body: input.body,
      contentType: input.contentType,
      signal: AbortSignal.timeout(S3_PUT_TIMEOUT_MS),
    },
  );
  const response = await receiveResponse(input.fetchImpl(request));
  if (!response.ok) throw await s3ResponseFailure(response);
  await discardBody(response);
}
