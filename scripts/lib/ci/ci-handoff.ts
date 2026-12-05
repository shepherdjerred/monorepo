/**
 * Build-scoped handoff store for CI steps.
 *
 * Woodpecker has no build-scoped metadata store or artifact store, so steps
 * pass values through one SeaweedFS-backed object store keyed by pipeline
 * number. Every value takes the same path regardless of size, so there is no
 * pointer format, no producing-job identifier, and no second failure mode.
 */

import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";
import { requireEnv } from "../run.ts";
import { SEAWEEDFS_ENDPOINT } from "../seaweedfs.ts";
import {
  CiObjectStoreHttpError,
  withCiObjectStoreRetry,
} from "./ci-object-store-retry.ts";

export const CI_HANDOFF_BUCKET = "ci-handoff";

/**
 * SeaweedFS requires s3v4 signing against a pinned region; `us-east-1` matches
 * `SEAWEEDFS_AWS_ENV` so CLI and signed-request callers agree.
 */
export const CI_HANDOFF_REGION = "us-east-1";

const HANDOFF_KEY_PATTERN = /^\w[\w.-]*$/u;
const PIPELINE_NUMBER_PATTERN = /^\d+$/u;

export type CiHandoffConfig = {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly pipelineNumber: string;
};

export type HandoffFetch = (request: Request) => Promise<Response>;

/**
 * Object key for one handoff value.
 *
 * Both components are validated rather than escaped: a key that needs escaping
 * is a caller bug, and silently rewriting it would let two distinct keys share
 * one object.
 */
export function handoffObjectKey(pipelineNumber: string, key: string): string {
  if (!PIPELINE_NUMBER_PATTERN.test(pipelineNumber)) {
    throw new Error(`invalid CI handoff pipeline number: ${pipelineNumber}`);
  }
  if (!HANDOFF_KEY_PATTERN.test(key)) {
    throw new Error(`invalid CI handoff key: ${key}`);
  }
  return `${pipelineNumber}/${key}.json`;
}

export function ciHandoffConfigFromEnv(): CiHandoffConfig {
  return {
    accessKeyId: requireEnv("SEAWEEDFS_HANDOFF_ACCESS_KEY_ID"),
    secretAccessKey: requireEnv("SEAWEEDFS_HANDOFF_SECRET_ACCESS_KEY"),
    endpoint: SEAWEEDFS_ENDPOINT,
    bucket: CI_HANDOFF_BUCKET,
    region: CI_HANDOFF_REGION,
    pipelineNumber: requireEnv("CI_PIPELINE_NUMBER"),
  };
}

function signingConfig(config: CiHandoffConfig) {
  return {
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    endpoint: config.endpoint,
    bucket: config.bucket,
    region: config.region,
    forcePathStyle: true,
  };
}

/**
 * Publish a handoff value for later steps in the same pipeline.
 *
 * The trailing newline matches the previous artifact format so consumers that
 * pipe the raw body into `jq` or a shell variable behave identically.
 */
export async function writeJsonHandoff(
  key: string,
  value: unknown,
  config: CiHandoffConfig = ciHandoffConfigFromEnv(),
  fetchImpl: HandoffFetch = fetch,
): Promise<void> {
  const objectKey = handoffObjectKey(config.pipelineNumber, key);
  const body = `${JSON.stringify(value)}\n`;
  await withCiObjectStoreRetry(async () => {
    const response = await fetchImpl(
      createSignedS3Request(signingConfig(config), {
        method: "PUT",
        key: objectKey,
        body,
        contentType: "application/json",
      }),
    );
    await response.body?.cancel();
    if (!response.ok)
      throw new CiObjectStoreHttpError(
        `could not publish CI handoff ${key} (${response.status.toString()})`,
        response.status,
      );
  });
}

/** Read a legitimately optional handoff. Only a confirmed HTTP 404 is absent. */
export async function readOptionalHandoff(
  key: string,
  config: CiHandoffConfig = ciHandoffConfigFromEnv(),
  fetchImpl: HandoffFetch = fetch,
): Promise<string | undefined> {
  const objectKey = handoffObjectKey(config.pipelineNumber, key);
  return withCiObjectStoreRetry(async () => {
    const response = await fetchImpl(
      createSignedS3Request(signingConfig(config), {
        method: "GET",
        key: objectKey,
      }),
    );
    if (response.ok) return response.text();
    await response.body?.cancel();
    if (response.status === 404) return;
    throw new CiObjectStoreHttpError(
      `could not read CI handoff ${key} (${response.status.toString()})`,
      response.status,
    );
  });
}

/** Require the producer's handoff, including when its payload is an empty map. */
export async function readRequiredHandoff(
  key: string,
  config: CiHandoffConfig = ciHandoffConfigFromEnv(),
  fetchImpl: HandoffFetch = fetch,
): Promise<string> {
  const body = await readOptionalHandoff(key, config, fetchImpl);
  if (body === undefined)
    throw new Error(
      `required CI handoff ${key} is missing (404); the producing step did not publish it`,
    );
  return body;
}
