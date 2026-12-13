import { isDeepStrictEqual } from "node:util";
import { readFile } from "node:fs/promises";
import catalog from "@shepherdjerred/ops-model/catalog-document.json" with { type: "json" };
import targets from "@shepherdjerred/ops-model/image-targets.json" with { type: "json" };
import imageRegistry from "@shepherdjerred/version-catalog/image-registry.json" with { type: "json" };
import opsManifest from "../../../../ops-model/package.json" with { type: "json" };
import versionManifest from "../../../../version-catalog/package.json" with { type: "json" };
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
  parseLockfile,
} from "../../../../../ci/scripts/selectors/select-image-targets-lockfile.ts";

export class ImageRefreshPolicyMismatch extends DeliveryError {
  constructor(path: string) {
    super(
      "PAUSED",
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
  [
    "package.json",
    new URL("../../../../../package.json", import.meta.url).href,
  ],
  ["bun.lock", new URL("../../../../../bun.lock", import.meta.url).href],
  ["bunfig.toml", new URL("../../../../../bunfig.toml", import.meta.url).href],
  [
    "ci/scripts/selectors/select-image-targets-lockfile.ts",
    new URL(
      "../../../../../ci/scripts/selectors/select-image-targets-lockfile.ts",
      import.meta.url,
    ).href,
  ],
] as const;

const POLICY_WORKSPACES = ["packages/ops-model", "packages/version-catalog"];
function rootResolutionInputs(text: string) {
  const value = JSON.parse(text) as Record<string, unknown>;
  return Object.fromEntries(
    [
      "catalog",
      "catalogs",
      "overrides",
      "patchedDependencies",
      "trustedDependencies",
    ].map((key) => [key, value[key] ?? null]),
  );
}

function policyLockFingerprint(text: string): string {
  const lock = parseLockfile(text);
  const fingerprint = closureFingerprint(POLICY_WORKSPACES, lock);
  const ids = closurePackageIds(POLICY_WORKSPACES, lock);
  if (fingerprint === null || ids === null)
    throw new Error("Missing policy workspace");
  const patches = (JSON.parse(lock.sentinel) as unknown[])[2];
  if (
    typeof patches === "object" &&
    patches !== null &&
    Object.keys(patches).some((id) => ids.has(id))
  )
    throw new Error("Patched policy dependencies cannot be verified");
  return fingerprint;
}

/** Compare the running policy to the exact reviewed source before using its ownership rules. */
export function createImageRefreshSourcePolicy(options: {
  githubToken: string | undefined;
  fetch?: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
}) {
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
          return [
            path,
            await readFile(new URL(import.meta.resolve(specifier)), "utf8"),
          ] as const;
        } catch {
          throw new DeliveryError(
            "PAUSED",
            `Running image policy unavailable: ${path}`,
          );
        }
      }),
    );
    for (const [path, originalExpected] of [...documents, ...implementations]) {
      let expected: unknown = originalExpected;
      let response: Response;
      try {
        response = await (options.fetch ?? fetch)(
          `https://api.github.com/repos/shepherdjerred/monorepo/contents/${path}?ref=${revision}`,
          {
            headers: {
              Authorization: `Bearer ${options.githubToken}`,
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
      let actual: unknown;
      try {
        const text = new TextDecoder().decode(
          await boundedBody(
            response,
            4 * 1024 * 1024,
            "Reviewed source policy",
          ),
        );
        actual =
          typeof expected === "string" ? text : (JSON.parse(text) as unknown);
      } catch {
        throw new DeliveryError(
          "PAUSED",
          "Reviewed source policy is invalid or exceeds the limit",
        );
      }
      try {
        if (
          path === "bun.lock" &&
          typeof actual === "string" &&
          typeof expected === "string"
        ) {
          if (
            parseLockfile(actual).sentinel !== parseLockfile(expected).sentinel
          )
            throw new ImageRefreshPolicyMismatch(path);
          actual = policyLockFingerprint(actual);
          expected = policyLockFingerprint(expected);
        } else if (
          path === "package.json" &&
          typeof actual === "string" &&
          typeof expected === "string"
        ) {
          actual = rootResolutionInputs(actual);
          expected = rootResolutionInputs(expected);
        }
      } catch (error) {
        if (error instanceof ImageRefreshPolicyMismatch) throw error;
        throw new DeliveryError(
          "PAUSED",
          `Image policy dependency resolution unavailable: ${path}`,
        );
      }
      if (!isDeepStrictEqual(actual, expected))
        throw new ImageRefreshPolicyMismatch(path);
    }
    return {
      targets: [...APPLICATION_IMAGE_TARGETS, ...INFRASTRUCTURE_IMAGE_TARGETS],
      owners: publicationOwners(),
    };
  };
}
