import { asRecord } from "../../../scripts/lib/json.ts";
import { TransientError } from "../../../scripts/lib/transient-error.ts";
import {
  bakeFailureIsTransient,
  retryTransientBuildx,
  type BuildxCommandResult,
} from "./bake-retry.ts";
import { parseStringArray } from "../migration-core.ts";
import { APPLICATION_IMAGE_TARGETS } from "./image-targets.ts";
import type { PushOutcome } from "./bake-image-push-types.ts";

export type ImageCommandExecutor = (
  command: readonly string[],
  environment?: Readonly<Record<string, string | undefined>>,
) => Promise<BuildxCommandResult>;

export function sourceLabelVerifier(
  override: ((image: string) => Promise<void>) | undefined,
  executor: ImageCommandExecutor,
): (image: string) => Promise<void> {
  return override ?? (async (image) => assertImageSourceLabel(image, executor));
}

const applicationImageTargets = new Set(APPLICATION_IMAGE_TARGETS);
const monorepoSource = "https://github.com/shepherdjerred/monorepo";
const sourceLabel = "org.opencontainers.image.source";

// Registry/BuildKit diagnostics that specifically mean the requested manifest
// or repository does not exist — the only inspect failure that legitimately
// maps to an unresolvable image. `not found` is matched only when tied to a
// manifest/reference or the requested `@sha256:` digest, so unrelated failures
// (e.g. a missing credential helper: "executable file not found in $PATH") stay
// unclassified errors and fail loud. Anything else non-transient is unclassified.
const IMAGE_ABSENT_PATTERN =
  /manifest[ _]unknown|name[ _]unknown|(?:manifest|reference|@sha256:[\da-f]{64})[^\n]*not found/i;
const HTTP_NOT_FOUND_PATTERN =
  /\bHTTP(?:\/\d(?:\.\d)?)?\s+404\b|\bstatus(?:\s+code)?(?:\s+|[=:]\s*)404\b|\b404\s+Not Found\b/i;
const EXACT_DIGEST_REFERENCE_PATTERN = /@sha256:[\da-f]{64}$/i;

function exactDigestInspectIsPropagating(
  image: string,
  diagnostics: string,
): boolean {
  return (
    EXACT_DIGEST_REFERENCE_PATTERN.test(image) &&
    (IMAGE_ABSENT_PATTERN.test(diagnostics) ||
      HTTP_NOT_FOUND_PATTERN.test(diagnostics))
  );
}

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = asRecord(value);
  if (record === null) {
    throw new TypeError("runtime fingerprint contains a non-JSON value");
  }
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/**
 * Environment entries that carry a disposable build identity for application
 * images. The application bake injects `VERSION=<build number>` and
 * `GIT_SHA=<commit>` on every push, so including them in the runtime
 * fingerprint would make every commit look like a content change. CI images do
 * not bake these identities — any `VERSION=`/`GIT_SHA=` entry in a CI image is
 * meaningful runtime configuration — so CI callers pass a different prefix set
 * (see `CI_IMAGE_IGNORED_ENV_PREFIXES`).
 */
export const APPLICATION_IGNORED_ENV_PREFIXES: readonly string[] = [
  "GIT_SHA=",
  "VERSION=",
];

/**
 * CI images carry no disposable build identity in their runtime environment,
 * so every `Env` entry is meaningful configuration and none are stripped.
 */
export const CI_IMAGE_IGNORED_ENV_PREFIXES: readonly string[] = [];

function normalizedRuntimeConfig(
  value: unknown,
  ignoredEnvPrefixes: readonly string[],
): Record<string, unknown> {
  const config = asRecord(value);
  if (config === null) {
    throw new TypeError("image runtime config must be an object");
  }
  const normalized: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(config)) {
    if (key === "Env") {
      const environment = parseStringArray(field, "image runtime environment");
      normalized[key] = environment.filter(
        (entry) =>
          !ignoredEnvPrefixes.some((prefix) => entry.startsWith(prefix)),
      );
    } else {
      normalized[key] = field;
    }
  }
  return normalized;
}

export function runtimeFingerprintFromImage(
  value: unknown,
  ignoredEnvPrefixes: readonly string[] = APPLICATION_IGNORED_ENV_PREFIXES,
): string {
  const image = asRecord(value);
  if (image === null) throw new TypeError("image metadata must be an object");
  const architecture = image["architecture"];
  const os = image["os"];
  const rootfs = asRecord(image["rootfs"]);
  if (
    typeof architecture !== "string" ||
    typeof os !== "string" ||
    rootfs === null
  ) {
    throw new TypeError(
      "image metadata must contain architecture, os, and rootfs",
    );
  }
  const rootfsType = rootfs["type"];
  if (typeof rootfsType !== "string") {
    throw new TypeError("image rootfs must contain a type");
  }
  const diffIds = parseStringArray(rootfs["diff_ids"], "image rootfs diff_ids");
  const fingerprintInput: Record<string, unknown> = {
    architecture,
    os,
    rootfs: { type: rootfsType, diff_ids: diffIds },
    config: normalizedRuntimeConfig(image["config"], ignoredEnvPrefixes),
  };
  const variant = image["variant"];
  if (typeof variant === "string") fingerprintInput["variant"] = variant;
  const osVersion = image["os.version"];
  if (osVersion !== undefined) {
    if (typeof osVersion !== "string") {
      throw new TypeError("image os.version must be a string");
    }
    fingerprintInput["os.version"] = osVersion;
  }
  const osFeatures = image["os.features"];
  if (osFeatures !== undefined) {
    fingerprintInput["os.features"] = parseStringArray(
      osFeatures,
      "image os.features",
    );
  }
  return new Bun.CryptoHasher("sha256")
    .update(canonicalJson(fingerprintInput))
    .digest("hex");
}

export async function assertImageSourceLabel(
  image: string,
  executor: ImageCommandExecutor,
): Promise<void> {
  const result = await executor([
    "docker",
    "buildx",
    "imagetools",
    "inspect",
    image,
    "--format",
    "{{json .Image.Config.Labels}}",
  ]);
  const diagnostics = `${result.stdout}\n${result.stderr}`;
  const detail = result.stderr.trim() || result.stdout.trim();
  if (result.exitCode !== 0) {
    if (
      bakeFailureIsTransient(diagnostics) ||
      exactDigestInspectIsPropagating(image, diagnostics)
    ) {
      throw new TransientError(
        `Transient failure inspecting source label for ${image}: ${detail}`,
      );
    }
    throw new Error(`Could not inspect source label for ${image}: ${detail}`);
  }

  let value: unknown;
  try {
    value = JSON.parse(result.stdout);
  } catch (error) {
    throw new TransientError(
      `Invalid source-label metadata for ${image}: ${String(error)}`,
    );
  }
  const labels = asRecord(value);
  if (labels === null) {
    throw new TypeError(`Source-label metadata for ${image} must be an object`);
  }
  if (labels[sourceLabel] !== monorepoSource) {
    throw new Error(`${image} must carry ${sourceLabel}=${monorepoSource}`);
  }
}

export async function imageRuntimeFingerprint(
  image: string,
  executor: ImageCommandExecutor,
  ignoredEnvPrefixes: readonly string[] = APPLICATION_IGNORED_ENV_PREFIXES,
): Promise<string | undefined> {
  const result = await executor([
    "docker",
    "buildx",
    "imagetools",
    "inspect",
    image,
    "--format",
    "{{json .Image}}",
  ]);
  if (result.exitCode === 0) {
    return runtimeFingerprintFromImage(
      JSON.parse(result.stdout),
      ignoredEnvPrefixes,
    );
  }
  const diagnostics = `${result.stdout}\n${result.stderr}`;
  const detail = result.stderr.trim() || result.stdout.trim();
  // A transient registry/BuildKit failure (timeout, rate limit, TLS, 5xx, …)
  // must NOT collapse to `undefined`: that would rethrow a candidate failure
  // without diagnostics (an unretryable exit 1) and misclassify a pinned-image
  // failure as `pin-unresolvable-bumped`, changing the promotion outcome on a
  // temporary blip. Preserve the diagnostics as a TransientError so `runMain`
  // exits EXIT_TRANSIENT for the CI retry wrapper.
  if (bakeFailureIsTransient(diagnostics)) {
    throw new TransientError(
      `Transient failure inspecting ${image}: ${detail}`,
    );
  }
  // Only an explicitly recognized missing-image response yields `undefined` —
  // the legitimate signal that a pin or candidate is truly unresolvable. Every
  // other unclassified failure (auth, quota, malformed response) must fail loud
  // rather than silently promote a candidate against a pin we could not read.
  if (IMAGE_ABSENT_PATTERN.test(diagnostics)) {
    return undefined;
  }
  throw new Error(`Unclassified failure inspecting ${image}: ${detail}`);
}

export async function classifyRuntimeChange(
  options: {
    readonly image: string;
    readonly pinnedDigest: string;
    readonly candidateFingerprint: string;
  },
  getRuntimeFingerprint: (image: string) => Promise<string | undefined>,
): Promise<"content-unchanged" | "pin-unresolvable-bumped" | "bumped"> {
  const { image, pinnedDigest, candidateFingerprint } = options;
  const oldFingerprint = await getRuntimeFingerprint(
    `${image}@${pinnedDigest}`,
  );
  if (oldFingerprint === undefined) return "pin-unresolvable-bumped";
  return oldFingerprint === candidateFingerprint
    ? "content-unchanged"
    : "bumped";
}

/** Classify a pushed candidate's runtime against the original it would replace. */
export async function runtimeOutcome(
  options: {
    readonly image: string;
    readonly candidate: string;
    readonly original: { readonly digest: string } | undefined;
  },
  getRuntimeFingerprint: (image: string) => Promise<string | undefined>,
): Promise<PushOutcome["outcome"]> {
  const { image, candidate, original } = options;
  const candidateFingerprint = await getRuntimeFingerprint(candidate);
  if (candidateFingerprint === undefined)
    throw new TransientError(`Candidate unavailable: ${candidate}`);
  return original === undefined
    ? "no-pin-bumped"
    : classifyRuntimeChange(
        { image, pinnedDigest: original.digest, candidateFingerprint },
        getRuntimeFingerprint,
      );
}

/**
 * The exact-digest smoke harness. A retained original passed the harness that
 * ran when it was registered; once these change, it has not met the new one.
 */
export const EXACT_SMOKE_HARNESS: readonly string[] = [
  "ci/application-image-smoke.Dockerfile",
  "ci/scripts/images/application-image-runtime.ts",
];

/**
 * Whether this run must prove a changed exact-smoke harness. A fallback
 * selection has no diff, so the change set is unknown and the answer is yes.
 */
export async function exactSmokeHarnessChanged(
  fallbackReason: string,
  report: string,
): Promise<boolean> {
  if (fallbackReason !== "") return true;
  const changed = asRecord(await Bun.file(report).json())?.["changedPaths"];
  if (
    !Array.isArray(changed) ||
    !changed.every((path) => typeof path === "string")
  ) {
    throw new TypeError(`${report} must list changedPaths`);
  }
  return changed.some((path) => EXACT_SMOKE_HARNESS.includes(path));
}

export async function runExactCandidateSmoke(
  options: {
    readonly target: string;
    readonly candidate: string;
    readonly contractHash: string;
  },
  executor: ImageCommandExecutor,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const { target, candidate, contractHash } = options;
  if (!applicationImageTargets.has(target)) {
    throw new Error(`Exact candidate smoke is not defined for ${target}`);
  }
  const exitCode = await retryTransientBuildx(() =>
    executor(
      [
        "docker",
        "buildx",
        "build",
        "--builder",
        "ci",
        "--file",
        "ci/application-image-smoke.Dockerfile",
        "--build-arg",
        `CANDIDATE_IMAGE=${candidate}`,
        "--build-arg",
        `SMOKE_TARGET=${target}`,
        "--build-arg",
        `EXPECTED_CONTRACT_HASH=${contractHash}`,
        ".",
      ],
      environment,
    ),
  );
  if (exitCode !== 0) {
    throw new Error(`Exact-digest smoke failed for ${target} (${candidate})`);
  }
}
