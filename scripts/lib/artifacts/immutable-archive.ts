import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { withCiObjectStoreRetry } from "../ci/ci-object-store-retry.ts";
import { runAllowExit, requireEnv } from "../run.ts";
import { SEAWEEDFS_AWS_ENV, SEAWEEDFS_ENDPOINT } from "../seaweedfs.ts";
import {
  decompressStaticArchive,
  staticArchiveDigest,
} from "../static-site-archive.ts";
import { TransientError } from "../transient-error.ts";

const ARCHIVE_SUFFIXES = [".json", ".tar", ".tgz", ".tar.gz"] as const;
/** An unreachable or restarting store; never a refusal such as 403 or 412. */
const AWS_TRANSIENT_FAILURE =
  /^(?:(?:fatal error|aws: \[ERROR\]): (?:Could not connect to the endpoint URL:|An error occurred \((?:5\d\d|InternalError|ServiceUnavailable|SlowDown)\) )|download failed: .* (?:AWS_ERROR_S3_INTERNAL_ERROR|AWS_IO_DNS_[A-Z_]+):)/mu;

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
    /^sites\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\/[a-f0-9]{64}\.tar\.zst$/u.test(
      key,
    ) &&
    key.endsWith(`/${digest.slice(7)}.tar.zst`)
  )
    return key;
  if (
    !ARCHIVE_SUFFIXES.some((suffix) =>
      key.endsWith(`/${digest.slice(7)}${suffix}`),
    )
  )
    throw new Error("Archive key must contain its exact content digest");
  return key;
}

/**
 * Delivery's retention pass deletes an unreferenced archive once it is
 * RETENTION_MINIMUM_AGE_DAYS (14) old. A build that reproduces such an
 * archive uploads nothing, so its object must become young again before the
 * build registers it. Half that age leaves a week for the registration.
 */
const REUSED_ARCHIVE_REFRESH_AGE_MS = 7 * 86_400_000;

type AwsOptions = Parameters<typeof runAllowExit>[1];

function s3api(operation: string, key: string, ...rest: string[]): string[] {
  return [
    "aws",
    "s3api",
    operation,
    "--bucket",
    "delivery-artifacts",
    "--key",
    key,
    ...rest,
    "--endpoint-url",
    SEAWEEDFS_ENDPOINT,
    "--no-cli-pager",
  ];
}

async function archiveState(key: string, options: AwsOptions) {
  const head = await runAllowExit(
    s3api(
      "head-object",
      key,
      "--query",
      "[LastModified,ETag]",
      "--output",
      "text",
    ),
    { ...options, capture: true },
  );
  const [lastModified = "", etag = ""] = head.stdout.trim().split(/\s+/u);
  const modified = Date.parse(lastModified);
  if (etag === "" || head.exitCode !== 0 || Number.isNaN(modified))
    throw new TransientError(
      `Reused archive age is unreadable (exit ${String(head.exitCode)})`,
    );
  return {
    etag,
    old: Date.now() - modified >= REUSED_ARCHIVE_REFRESH_AGE_MS,
  };
}

/**
 * Restarts a reused archive's retention age by writing the same bytes again
 * with a different ETag. The retention pass deletes an object only while its
 * ETag is the one it listed, so whichever of the two runs last, the archive
 * exists afterwards. SeaweedFS keeps the ETag on a self-copy and ignores a
 * last-modified condition, so the upload form changes instead: a multipart
 * ETag ends in its part count, a plain one has none.
 */
async function refreshReusedArchive(
  input: { key: string; uri: string; file: string },
  options: AwsOptions,
): Promise<void> {
  const { key, uri, file } = input;
  const configDirectory = await mkdtemp(
    path.join(tmpdir(), "archive-refresh-"),
  );
  const multipart = path.join(configDirectory, "aws-config");
  try {
    await Bun.write(multipart, "[default]\ns3 =\n  multipart_threshold = 1\n");
    const before = await withCiObjectStoreRetry(() =>
      archiveState(key, options),
    );
    if (!before.old) return;
    await withCiObjectStoreRetry(async () => {
      const upload = before.etag.includes("-")
        ? await runAllowExit(s3api("put-object", key, "--body", file), options)
        : await runAllowExit(
            [
              "aws",
              "s3",
              "cp",
              file,
              uri,
              "--endpoint-url",
              SEAWEEDFS_ENDPOINT,
              "--only-show-errors",
            ],
            {
              ...options,
              env: { ...options?.env, AWS_CONFIG_FILE: multipart },
            },
          );
      const after = await archiveState(key, options);
      if (upload.exitCode !== 0 || after.old || after.etag === before.etag)
        throw new TransientError(
          `Reused archive was not refreshed (upload exit ${String(upload.exitCode)})`,
        );
    });
  } finally {
    await rm(configDirectory, { recursive: true });
  }
}

/**
 * Conditional creation plus byte readback survives both retries and lost
 * upload responses. An upload the store could not serve is repeated with its
 * readback, since a new archive is otherwise missing once the store returns.
 * An archive that already existed also has its retention age restarted, so the
 * caller can register it.
 */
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
  let publication: Awaited<ReturnType<typeof runAllowExit>> | undefined;
  await withCiObjectStoreRetry(async () => {
    if (
      publication === undefined ||
      AWS_TRANSIENT_FAILURE.test(publication.stderr)
    )
      publication = await runAllowExit(
        s3api("put-object", key, "--body", input.file, "--if-none-match", "*"),
        options,
      );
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
    if (
      AWS_TRANSIENT_FAILURE.test(publication.stderr) ||
      AWS_TRANSIENT_FAILURE.test(readback.stderr)
    )
      throw new TransientError(message);
    throw new Error(message);
  });
  if (key.endsWith(".tar.zst")) {
    await decompressStaticArchive({
      archive: input.readback,
      expectedDigest: input.digest,
    });
  } else if ((await staticArchiveDigest(input.readback)) !== input.digest)
    throw new Error("Published archive failed immutable byte readback");
  if (publication?.exitCode !== 0)
    await refreshReusedArchive(
      { key, uri: input.uri, file: input.file },
      options,
    );
}
