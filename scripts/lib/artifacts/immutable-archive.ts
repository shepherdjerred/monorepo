import { withCiObjectStoreRetry } from "../ci/ci-object-store-retry.ts";
import { runAllowExit, requireEnv } from "../run.ts";
import { SEAWEEDFS_AWS_ENV, SEAWEEDFS_ENDPOINT } from "../seaweedfs.ts";
import { staticArchiveDigest } from "../static-site-archive.ts";
import { TransientError } from "../transient-error.ts";

const ARCHIVE_SUFFIXES = [".json", ".tar", ".tgz", ".tar.gz"] as const;
const AWS_TRANSIENT_READBACK =
  /^(?:fatal error: Could not connect to the endpoint URL:|download failed: .* (?:AWS_ERROR_S3_INTERNAL_ERROR|AWS_IO_DNS_[A-Z_]+):)/mu;

/**
 * The delivery-artifacts key of an immutable archive URI. The key ends in the
 * archive's exact content digest: a plugin manifest, a site or Tofu tar, an
 * npm package tarball, or a Git source's commit tarball.
 */
export function immutableArchiveKey(uri: string, digest: string): string {
  const key = /^s3:\/\/delivery-artifacts\/(.+)$/u.exec(uri)?.[1];
  if (key === undefined || !/^sha256:[a-f0-9]{64}$/u.test(digest))
    throw new Error("Invalid immutable archive target");
  if (
    !ARCHIVE_SUFFIXES.some((suffix) =>
      key.endsWith(`/${digest.slice(7)}${suffix}`),
    )
  )
    throw new Error("Archive key must contain its exact content digest");
  return key;
}

/** Conditional creation plus byte readback survives both retries and lost upload responses. */
export async function publishImmutableArchive(input: {
  uri: string;
  file: string;
  readback: string;
  digest: string;
}): Promise<void> {
  const key = immutableArchiveKey(input.uri, input.digest);
  const options = {
    env: {
      ...SEAWEEDFS_AWS_ENV,
      AWS_ACCESS_KEY_ID: requireEnv("DELIVERY_ARCHIVE_PUBLISHER_ACCESS_KEY_ID"),
      AWS_SECRET_ACCESS_KEY: requireEnv(
        "DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY",
      ),
    },
    unsetEnv: ["OP_SERVICE_ACCOUNT_TOKEN", "AWS_SESSION_TOKEN"],
  };
  const publication = await runAllowExit(
    [
      "aws",
      "s3api",
      "put-object",
      "--bucket",
      "delivery-artifacts",
      "--key",
      key,
      "--body",
      input.file,
      "--if-none-match",
      "*",
      "--endpoint-url",
      SEAWEEDFS_ENDPOINT,
      "--no-cli-pager",
    ],
    options,
  );
  await withCiObjectStoreRetry(async () => {
    const readback = await runAllowExit(
      [
        "aws",
        "s3",
        "cp",
        input.uri,
        input.readback,
        "--endpoint-url",
        SEAWEEDFS_ENDPOINT,
      ],
      options,
    );
    if (readback.exitCode === 0) return;
    const message = `Immutable archive publication is unconfirmed (upload exit ${String(publication.exitCode)}, readback exit ${String(readback.exitCode)})`;
    if (AWS_TRANSIENT_READBACK.test(readback.stderr))
      throw new TransientError(message);
    throw new Error(message);
  });
  const digest = await staticArchiveDigest(input.readback);
  if (digest !== input.digest)
    throw new Error("Published archive failed immutable byte readback");
}
