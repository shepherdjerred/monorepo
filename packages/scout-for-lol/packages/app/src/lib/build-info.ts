import { z } from "zod";
import {
  DEV_PLACEHOLDER,
  scoutReleaseVersion,
  siteRelease,
} from "@scout-for-lol/data/build-identity.ts";

/**
 * This build's identity. The release is the site's content identity
 * (`scout-site@sha256:…`), read from the page's meta tag, which
 * scripts/release/scout-site-release.ts writes after the build.
 * VITE_CONTRACT_HASH is the tRPC contract hash. No release, build number or
 * commit is baked into the bundle, so an unchanged rebuild on a later commit
 * reproduces the same archive and Delivery retains it.
 * The human-facing release and commit come from the deployed backend
 * (GET /api/version). Both values are absent in local dev, where the "dev"
 * contract hash also disables the contract-mismatch chip.
 */
const EnvSchema = z.object({
  VITE_CONTRACT_HASH: z.string().min(1).optional(),
});

export type BuildInfo = {
  /** Content-addressed archive identity, or undefined outside a release build. */
  release: string | undefined;
  contractHash: string;
};

function readBuildInfo(): BuildInfo {
  const parsed = EnvSchema.safeParse(import.meta.env);
  const env = parsed.success ? parsed.data : {};
  return {
    release: siteRelease(globalThis.document),
    contractHash: env.VITE_CONTRACT_HASH ?? DEV_PLACEHOLDER,
  };
}

/** This bundle's build identity. */
export const buildInfo: BuildInfo = readBuildInfo();

/** Shape of GET /api/version (the backend's build identity). */
export const VersionResponseSchema = z.object({
  version: z.string().min(1).transform(scoutReleaseVersion),
  gitSha: z.string().min(1),
  contractHash: z.string().min(1),
  // Older backend images predate this owner-only diagnostic capability.
  canViewContractMismatch: z.boolean().default(false),
});

export type VersionResponse = z.infer<typeof VersionResponseSchema>;

/** Fetch the deployed backend's build/debug metadata from GET /api/version. */
export async function fetchBackendVersion(): Promise<VersionResponse> {
  const response = await fetch("/api/version", {
    credentials: "include",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`GET /api/version failed: ${response.status.toString()}`);
  }
  const body: unknown = await response.json();
  return VersionResponseSchema.parse(body);
}

export const BACKEND_VERSION_QUERY_OPTIONS = {
  queryKey: ["backend-version"],
  queryFn: fetchBackendVersion,
  staleTime: 5 * 60 * 1000,
  retry: false,
};

/**
 * Whether the app bundle and the backend were built against different tRPC
 * contracts. Compares contract hashes only — NEVER versions: the backend
 * image is content-gated, so a healthy release pair routinely carries
 * different build numbers. A "dev"/unknown hash on either side disables the
 * check (local dev, pre-feature builds).
 */
export function isContractMismatch(
  localHash: string,
  remoteHash: string,
): boolean {
  return (
    localHash !== DEV_PLACEHOLDER &&
    remoteHash !== DEV_PLACEHOLDER &&
    localHash.length > 0 &&
    remoteHash.length > 0 &&
    localHash !== remoteHash
  );
}

/** First 7 chars of a git SHA (or the whole string when shorter). */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

const ARCHIVE_DIGEST_MARKER = "@sha256:";

/**
 * Short form of the archive identity for the mismatch chip
 * (`scout-site@sha256:0123456789ab`), or "none" outside a release build.
 */
export function shortArchiveIdentity(release: string | undefined): string {
  if (release === undefined) return "none";
  const start = release.indexOf(ARCHIVE_DIGEST_MARKER);
  return start === -1
    ? release
    : release.slice(0, start + ARCHIVE_DIGEST_MARKER.length + 12);
}

/**
 * Footer release line: the deployed backend's version and commit. Undefined
 * until GET /api/version has answered, so the footer omits the line rather
 * than showing a placeholder — this bundle carries no build number of its own.
 */
export function deployedIdentity(
  backend: VersionResponse | undefined,
): { release: string; commit: string } | undefined {
  return backend === undefined
    ? undefined
    : { release: backend.version, commit: backend.gitSha };
}
