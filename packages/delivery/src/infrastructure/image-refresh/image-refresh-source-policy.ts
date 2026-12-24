import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import catalog from "@shepherdjerred/ops-model/catalog-document.json" with { type: "json" };
import targets from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };
import imageRegistry from "@shepherdjerred/version-catalog/image-registry.json" with { type: "json" };
import opsManifest from "@shepherdjerred/ops-model/package.json" with { type: "json" };
import versionManifest from "@shepherdjerred/version-catalog/package.json" with { type: "json" };
import {
  APPLICATION_IMAGE_TARGETS,
  INFRASTRUCTURE_IMAGE_TARGETS,
} from "@shepherdjerred/ops-model/image-targets.ts";
import { publicationOwners } from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { DeliveryError } from "#domain/error.ts";
import { boundedBody } from "#infrastructure/artifact-stores/oci-registry.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";
import {
  closureFingerprint,
  closurePackageIds,
  closurePackageKeys,
  isRecord,
  parseJsonc,
  parseLockfile,
  type Lockfile,
} from "@shepherdjerred/ops-model/images/image-selection-lockfile.ts";

export class ImageRefreshPolicyMismatch extends DeliveryError {
  constructor(path: string) {
    super(
      "POLICY_MISMATCH",
      `Running image policy differs from reviewed source: ${path}`,
    );
  }
}

/** A verified policy change supersedes a bound job; missing evidence remains retryable. */
export async function verifyFrozenImageRefreshPolicy(
  policy: (revision: string) => Promise<unknown>,
  revision: string,
) {
  try {
    await policy(revision);
  } catch (error) {
    if (error instanceof ImageRefreshPolicyMismatch)
      throw new StaleImageRefreshSource(error.message);
    throw error;
  }
}

/** The ownership and validation code used by both the service and the runner. */
export const IMAGE_REFRESH_POLICY_IMPLEMENTATIONS = [
  [
    "packages/delivery/src/infrastructure/image-refresh/image-refresh-source-policy.ts",
    import.meta.url,
  ],
  [
    "packages/ops-model/src/delivery-catalog/publication-owners.ts",
    "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts",
  ],
  [
    "packages/ops-model/src/delivery-catalog/core.ts",
    "@shepherdjerred/ops-model/delivery-catalog/core.ts",
  ],
  [
    "packages/ops-model/src/catalog-document-shape.ts",
    "@shepherdjerred/ops-model/catalog-document-shape.ts",
  ],
  [
    "packages/ops-model/src/images/image-targets.ts",
    "@shepherdjerred/ops-model/image-targets.ts",
  ],
  [
    "packages/version-catalog/src/image-registry.ts",
    "@shepherdjerred/version-catalog/image-registry",
  ],
  ["bun.lock", new URL("../../../../../bun.lock", import.meta.url).href],
  [
    "package.json",
    new URL("../../../../../package.json", import.meta.url).href,
  ],
  ["bunfig.toml", new URL("../../../../../bunfig.toml", import.meta.url).href],
  [
    "packages/ops-model/src/images/image-selection-lockfile.ts",
    "@shepherdjerred/ops-model/images/image-selection-lockfile.ts",
  ],
] as const;

const POLICY_WORKSPACES = ["packages/ops-model", "packages/version-catalog"];

type PolicyLock = {
  lock: Lockfile;
  ids: Set<string>;
  names: Set<string>;
  sentinel: Record<string, unknown>;
};

type PolicyLockPair = {
  actual: PolicyLock | undefined;
  expected: PolicyLock | undefined;
};

function lockPackageKeyName(key: string): string {
  const scoped = /(?:^|\/)(@[^/]+\/[^/]+)$/u.exec(key);
  return scoped?.[1] ?? key.slice(key.lastIndexOf("/") + 1);
}

function lockPackageIdName(id: string): string {
  const at = id.lastIndexOf("@");
  return at > 0 ? id.slice(0, at) : id;
}

function scopedResolutionMap(
  value: unknown,
  keep: (key: string) => boolean,
): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value))
    throw new TypeError("Resolution input must be an object");
  const kept = Object.fromEntries(
    Object.entries(value).filter(([key]) => keep(key)),
  );
  return Object.keys(kept).length === 0 ? null : kept;
}

function parsePolicyLock(text: string): PolicyLock {
  const lock = parseLockfile(text);
  const ids = closurePackageIds(POLICY_WORKSPACES, lock);
  const keys = closurePackageKeys(POLICY_WORKSPACES, lock, true);
  if (ids === null || keys === null)
    throw new Error("Missing policy workspace");
  const names = new Set([
    ...[...keys].map((key) => lockPackageKeyName(key)),
    ...[...ids].map((id) => lockPackageIdName(id)),
  ]);
  const raw = parseJsonc(text);
  if (!isRecord(raw)) throw new Error("Lockfile must be an object");
  const sentinel: Record<string, unknown> = {
    lockfileVersion: raw["lockfileVersion"] ?? null,
    configVersion: raw["configVersion"] ?? null,
    patchedDependencies: scopedResolutionMap(raw["patchedDependencies"], (id) =>
      ids.has(id),
    ),
    overrides: scopedResolutionMap(raw["overrides"], (name) => names.has(name)),
    catalog: raw["catalog"] ?? null,
    catalogs: raw["catalogs"] ?? null,
    trustedDependencies: raw["trustedDependencies"] ?? null,
  };
  for (const [key, value] of Object.entries(raw)) {
    if (key !== "workspaces" && key !== "packages" && !(key in sentinel))
      sentinel[key] = value;
  }
  return { lock, ids, names, sentinel };
}

function rootResolutionInputs(text: string, policyLock: PolicyLock) {
  const value = z.record(z.string(), z.unknown()).parse(JSON.parse(text));
  return {
    catalog: value["catalog"] ?? null,
    catalogs: value["catalogs"] ?? null,
    overrides: scopedResolutionMap(value["overrides"], (name) =>
      policyLock.names.has(name),
    ),
    patchedDependencies: scopedResolutionMap(
      value["patchedDependencies"],
      (id) => policyLock.ids.has(id),
    ),
    trustedDependencies: value["trustedDependencies"] ?? null,
  };
}

function policyLockFingerprint(policyLock: PolicyLock): string {
  const fingerprint = closureFingerprint(POLICY_WORKSPACES, {
    ...policyLock.lock,
    sentinel: "",
  });
  if (fingerprint === null) throw new Error("Missing policy workspace");
  if (policyLock.sentinel["patchedDependencies"] !== null)
    throw new Error("Patched policy dependencies cannot be verified");
  return fingerprint;
}

function samePolicyLock(actual: PolicyLock, expected: PolicyLock): boolean {
  if (!isDeepStrictEqual(actual.sentinel, expected.sentinel)) return false;
  return policyLockFingerprint(actual) === policyLockFingerprint(expected);
}

function sameRootManifest(
  actual: string,
  expected: string,
  locks: PolicyLockPair,
): boolean {
  if (locks.actual === undefined || locks.expected === undefined)
    throw new Error("Missing verified lockfile for package.json");
  const actualInputs = rootResolutionInputs(actual, locks.actual);
  const expectedInputs = rootResolutionInputs(expected, locks.expected);
  if (!isDeepStrictEqual(actualInputs, expectedInputs)) return false;
  if (
    actualInputs.patchedDependencies !== null ||
    expectedInputs.patchedDependencies !== null
  )
    throw new Error("Patched policy dependencies cannot be verified");
  return true;
}

type PolicyFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type PolicyLocalFileReader = (
  path: string,
  specifier: string,
) => Promise<string>;

async function readRunningPolicyFile(_path: string, specifier: string) {
  return readFile(new URL(import.meta.resolve(specifier)), "utf8");
}

async function reviewedPolicyFile(
  path: string,
  revision: string,
  options: { token: string; request: PolicyFetch },
  expected: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await options.request(
      `https://api.github.com/repos/shepherdjerred/monorepo/contents/${path}?ref=${revision}`,
      {
        headers: {
          Authorization: `Bearer ${options.token}`,
          Accept: "application/vnd.github.raw+json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    throw new DeliveryError("PAUSED", "Reviewed source policy unavailable");
  }
  if (!response.ok)
    throw new DeliveryError(
      "PAUSED",
      `Reviewed source policy unavailable (${String(response.status)})`,
    );
  try {
    const text = new TextDecoder().decode(
      await boundedBody(response, 4 * 1024 * 1024, "Reviewed source policy"),
    );
    return typeof expected === "string" ? text : (JSON.parse(text) as unknown);
  } catch {
    throw new DeliveryError(
      "PAUSED",
      "Reviewed source policy is invalid or exceeds the limit",
    );
  }
}

function samePolicyFile(
  path: string,
  actual: unknown,
  expected: unknown,
  locks: PolicyLockPair,
): boolean {
  if (typeof actual !== "string" || typeof expected !== "string")
    return isDeepStrictEqual(actual, expected);
  try {
    if (path === "bun.lock") {
      locks.actual = parsePolicyLock(actual);
      locks.expected = parsePolicyLock(expected);
      return samePolicyLock(locks.actual, locks.expected);
    }
    if (path === "package.json")
      return sameRootManifest(actual, expected, locks);
  } catch {
    throw new DeliveryError(
      "PAUSED",
      `Image policy dependency resolution unavailable: ${path}`,
    );
  }
  return actual === expected;
}

/** Compare the running policy to the exact reviewed source before using its ownership rules. */
export function createImageRefreshSourcePolicy(options: {
  githubToken: string | undefined;
  fetch?: PolicyFetch;
  readLocalFile?: PolicyLocalFileReader;
}) {
  const readLocal = options.readLocalFile ?? readRunningPolicyFile;
  return async (revision: string) => {
    if (!/^[a-f0-9]{40}$/u.test(revision))
      throw new DeliveryError("INVALID", "Invalid source revision");
    if (options.githubToken === undefined)
      throw new DeliveryError(
        "PAUSED",
        "GitHub source verification credentials are not configured",
      );
    const documents = [
      ["packages/ops-model/src/image-targets.json", targets],
      ["packages/ops-model/catalog-document.json", catalog],
      ["packages/version-catalog/src/image-registry.json", imageRegistry],
      ["packages/ops-model/package.json", opsManifest],
      ["packages/version-catalog/package.json", versionManifest],
    ] as const;
    const implementations = await Promise.all(
      IMAGE_REFRESH_POLICY_IMPLEMENTATIONS.map(async ([path, specifier]) => {
        try {
          return [path, await readLocal(path, specifier)] as const;
        } catch {
          throw new DeliveryError(
            "PAUSED",
            `Running image policy unavailable: ${path}`,
          );
        }
      }),
    );
    const locks: PolicyLockPair = { actual: undefined, expected: undefined };
    for (const [path, expected] of [...documents, ...implementations]) {
      const actual = await reviewedPolicyFile(
        path,
        revision,
        { token: options.githubToken, request: options.fetch ?? fetch },
        expected,
      );
      if (!samePolicyFile(path, actual, expected, locks))
        throw new ImageRefreshPolicyMismatch(path);
    }
    return {
      targets: [...APPLICATION_IMAGE_TARGETS, ...INFRASTRUCTURE_IMAGE_TARGETS],
      owners: publicationOwners(),
    };
  };
}
