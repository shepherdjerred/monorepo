import type { CiStep } from "./model.ts";
import type { CacheTrustDomain } from "./cache-trust-domain.ts";
import {
  parseVersionCatalog,
  versionCatalogMap,
} from "@shepherdjerred/version-catalog";
import catalog from "@shepherdjerred/version-catalog/catalog.json" with { type: "json" };

// Like the helper code, this image comes from the deployed extension's catalog,
// never from the unverified commit requesting a checkout.
const versions = versionCatalogMap(parseVersionCatalog(catalog));
const preparationVersion = versions["library/busybox"];
if (
  preparationVersion === undefined ||
  !/@sha256:[a-f\d]{64}$/u.test(preparationVersion)
)
  throw new Error("Source cache preparation requires a pinned BusyBox image");
export const SOURCE_CACHE_PREPARATION_IMAGE = `busybox:${preparationVersion}`;

const ordinaryCloneVersion = versions["woodpeckerci/plugin-git"];
if (
  ordinaryCloneVersion === undefined ||
  !/@sha256:[a-f\d]{64}$/u.test(ordinaryCloneVersion)
)
  throw new Error("Ordinary checkout requires a pinned Git clone image");
export const ORDINARY_CLONE_IMAGE = `docker.io/woodpeckerci/plugin-git:${ordinaryCloneVersion}`;

const SOURCE_CACHE_MAIN = "woodpecker-source-main";
export const SOURCE_CACHE_PR = "woodpecker-source-pr";
export const SOURCE_CACHE_CONTROL = "woodpecker-source-control";
export const SOURCE_CACHE_PATH = "/woodpecker/source-cache";
export const SOURCE_CACHE_CONTROL_PATH = "/woodpecker/source-control";

export function cloneEnvironment(cache: NonNullable<CiStep["sourceCache"]>) {
  return {
    CI_SOURCE_CACHE_COLD: String(cache.cold === true),
    CI_SOURCE_CACHE_TIER: cache.tier,
    CI_SOURCE_COMPACT: String(cache.compact ?? false),
    CI_SOURCE_INCREMENTAL: String(cache.incremental === true),
    ...(cache.gradle === undefined
      ? {}
      : { CI_GRADLE_SEED_IMAGE: cache.gradle.image }),
    ...(cache.prepared === undefined
      ? {}
      : {
          CI_PREPARED_PROFILE: cache.prepared.profile,
          CI_PREPARED_IMAGE: cache.prepared.image,
        }),
  };
}

// Only these train checks need the current tree alone.
const CURRENT_TREE_STEPS = new Set([
  "alert-dashboard-sqlite",
  "resume-build",
  "scout-design-audit-app-1",
  "scout-design-audit-app-2",
  "scout-design-audit-docs",
  "scout-design-audit-public",
  "trivy",
]);

// These jobs use the tree, the pinned train parent, or a comparison that can
// fetch older ancestors.
const TRAIN_HISTORY_STEPS = new Set([
  "playwright-apps-e2e",
  "playwright-media-e2e",
  "pr-dryrun",
  "semgrep",
  "tofu-validate",
  "train-gates",
  "train-image-smoke",
]);

// These producers use the checked-out files and immutable pipeline identity.
// They do not choose targets by comparing against an earlier release.
const MAIN_TREE_STEPS = new Set([
  "alert-dashboard-sqlite",
  "catalog-reconcile",
  "ci-images-register",
  "delivery-publish",
  "helm-push",
  "image-os-vulnerability-scan",
  "npm-package-archives",
  "resume-build",
  "tofu-archives",
]);

// Jobs which can build documentation ask the helper for exact page dates.
const PAGE_HISTORY_STEPS = new Set([
  "verify",
  "playwright-e2e",
  "scout-site-archives",
]);

// These selectors verify ancestry and can deepen for an older comparison.
const MAIN_SELECTOR_STEPS = new Set([
  "images",
  "playwright-apps-e2e",
  "playwright-media-e2e",
  "sites",
]);

/**
 * Only the pinned helper image's checkout writes either claim, never the code
 * under test, so the claim follows the trust domain rather than the branch:
 * trusted proposals share main's objects. The tier follows the branch: a
 * proposal may publish into less of the claim than default-branch work, so a
 * burst of owner pull requests cannot fill the claim main checks out from.
 */
export function cacheSourceSteps(
  steps: readonly CiStep[],
  input: {
    enabled: boolean;
    credentialless: boolean;
    trustDomain: CacheTrustDomain;
    /** A push or manual run on the default branch. */
    main: boolean;
    mainPush?: boolean;
    mergeTrain?: boolean;
    image?: string | undefined;
  },
): CiStep[] {
  if (!input.enabled || input.credentialless || input.image === undefined)
    return [...steps];
  const image = input.image;
  return steps.map((step) =>
    step.skipClone === true || step.backend === "local"
      ? step
      : {
          ...step,
          sourceCache: {
            image,
            ...checkoutMode(step.key, input),
            claim:
              input.trustDomain === "trusted"
                ? SOURCE_CACHE_MAIN
                : SOURCE_CACHE_PR,
            tier:
              input.main && input.trustDomain === "trusted"
                ? "main"
                : "proposal",
          },
        },
  );
}

function checkoutMode(
  key: string,
  input: Parameters<typeof cacheSourceSteps>[1],
) {
  const trusted = input.trustDomain === "trusted";
  if (input.main) {
    if (!trusted || input.mainPush !== true) return {};
    if (PAGE_HISTORY_STEPS.has(key)) return { compact: "pages" as const };
    if (MAIN_SELECTOR_STEPS.has(key)) return { compact: "train" as const };
    return MAIN_TREE_STEPS.has(key) ? { compact: true as const } : {};
  }
  if (input.mergeTrain !== true) return {};
  if (trusted && (key === "verify" || key === "playwright-e2e"))
    return { compact: "pages" as const };
  if (trusted && TRAIN_HISTORY_STEPS.has(key))
    return { compact: "train" as const };
  return CURRENT_TREE_STEPS.has(key) ? { compact: true as const } : {};
}
