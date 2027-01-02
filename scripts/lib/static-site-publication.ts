import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ArtifactInputSchema } from "@shepherdjerred/delivery/contract";
import { createStaticArchive } from "./static-site-archive.ts";
import { requireEnv } from "./run.ts";
import { publishImmutableArchive } from "./artifacts/immutable-archive.ts";

export const STATIC_ARCHIVE_BUCKET = "delivery-artifacts";
const DigestPattern = /^sha256:[a-f\d]{64}$/u;
const BucketPattern = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;

export function staticArchiveUri(bucket: string, digest: string): string {
  if (!BucketPattern.test(bucket) || !DigestPattern.test(digest))
    throw new Error("Invalid static archive identity");
  return `s3://${STATIC_ARCHIVE_BUCKET}/sites/${bucket}/${digest.slice("sha256:".length)}.tar`;
}

/**
 * Where a site archive can be stored: plain, or compressed with zstd. Both
 * names carry the digest of the uncompressed tar, so they are one artifact.
 */
export function staticArchiveUris(
  bucket: string,
  digest: string,
): { plain: string; compressed: string } {
  const plain = staticArchiveUri(bucket, digest);
  return { plain, compressed: `${plain}.zst` };
}

/** Which form a site archive URI names; refuses any other URI. */
export function staticArchiveFormat(
  uri: string,
  digest: string,
): "plain" | "compressed" {
  const bucket = /^s3:\/\/delivery-artifacts\/sites\/([^/]+)\//u.exec(uri)?.[1];
  if (bucket !== undefined && BucketPattern.test(bucket)) {
    const uris = staticArchiveUris(bucket, digest);
    if (uri === uris.plain) return "plain";
    if (uri === uris.compressed) return "compressed";
  }
  throw new Error("Static archive URI does not match its immutable digest");
}

/** The component a site archive registers (`archive:<bucket>`). */
export function staticSiteComponent(bucket: string): string {
  if (!BucketPattern.test(bucket))
    throw new Error("Invalid static archive identity");
  return `archive:${bucket}`;
}

export async function publishStaticSiteArchive(input: {
  bucket: string;
  source: string;
  metadataDirectory: string;
  requires?: Record<string, string>;
  publishArchive?: typeof publishImmutableArchive;
}): Promise<void> {
  const scratch = await mkdtemp(path.join(tmpdir(), "static-site-publish-"));
  try {
    const archive = path.join(scratch, "site.tar.zst");
    const { digest } = await createStaticArchive(input.source, archive);
    const { compressed: uri } = staticArchiveUris(input.bucket, digest);
    await (input.publishArchive ?? publishImmutableArchive)({
      uri,
      digest,
      file: archive,
      readback: path.join(scratch, "readback.tar.zst"),
    });
    const artifact = ArtifactInputSchema.parse({
      id: `ci/${requireEnv("CI_REPO_ID")}/${requireEnv("CI_PIPELINE_NUMBER")}/site/${input.bucket}`,
      component: staticSiteComponent(input.bucket),
      kind: "archive",
      uri,
      digest,
      runtimeDigests: [],
      requires: input.requires ?? {},
      version: `build-${requireEnv("CI_PIPELINE_NUMBER")}`,
    });
    await mkdir(input.metadataDirectory, { recursive: true });
    await Bun.write(
      path.join(input.metadataDirectory, `${input.bucket}.json`),
      `${JSON.stringify(artifact)}\n`,
    );
  } finally {
    await rm(scratch, { recursive: true });
  }
}
