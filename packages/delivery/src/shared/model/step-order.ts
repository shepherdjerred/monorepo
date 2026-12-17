/** Exactly one apply-safety preflight must precede exactly one sync. */
export function hasOrderedApplicationSync(steps: readonly { kind: string }[]) {
  const kinds = steps.map((step) => step.kind);
  const safety = kinds.indexOf("apply-safety");
  const sync = kinds.indexOf("sync");
  return (
    safety !== -1 &&
    sync !== -1 &&
    safety < sync &&
    kinds.filter((kind) => kind === "sync").length === 1 &&
    kinds.filter((kind) => kind === "apply-safety").length === 1
  );
}

/** A saved OpenTofu plan may be approved once before its apply. */
export function hasOrderedTofuPlan(steps: readonly { kind: string }[]) {
  const kinds = steps.map((step) => step.kind).join(",");
  return kinds === "plan,apply" || kinds === "plan,approve,apply";
}

/** Read-only gates that hold a release's restarting sync until nobody is disturbed by it. */
const PRE_SYNC_GATES: Readonly<Record<string, string>> = {
  "players-offline":
    "A players-offline gate runs before sync, which restarts the server",
  "stream-idle":
    "A stream-idle gate runs before sync, which restarts the streamer",
};

/**
 * A minecraft-upgrade reads the retained volume back after sync. Historical
 * `verified-restore` rows take that same path. A players-offline or
 * stream-idle gate holds the restart until nobody is disturbed by it, so it
 * comes before sync, and each kind only once.
 */
export function misplacedUpgrades(
  steps: readonly { kind: string; releaseMode?: string }[],
) {
  const sync = steps.findIndex((step) => step.kind === "sync");
  return [
    ...steps.flatMap((step, index) => {
      const gate = PRE_SYNC_GATES[step.kind];
      if (step.kind === "minecraft-upgrade" && index < sync)
        return [
          {
            code: "custom" as const,
            path: ["steps", index],
            message:
              "A minecraft-upgrade runs after sync and reads back the retained volume",
          },
        ];
      return gate !== undefined && index > sync
        ? [{ code: "custom" as const, path: ["steps", index], message: gate }]
        : [];
    }),
    ...Object.keys(PRE_SYNC_GATES).flatMap((kind) =>
      steps.filter((step) => step.kind === kind).length > 1
        ? [
            {
              code: "custom" as const,
              path: ["steps"],
              message: `A recipe holds at most one ${kind} gate`,
            },
          ]
        : [],
    ),
  ];
}

/**
 * Settlement, recovery and Forum candidate validation each read one
 * occurrence of these steps per release (`siteReleaseOf`,
 * `specializedStageKey`, `forumReleaseOf`, `stepApplicationOf`), while the
 * executor runs every step it is given. A recipe therefore holds at most one
 * of each across its Applications, compound sub-recipes included.
 */
export const ONE_SITE_STEP =
  "A recipe activates at most one static-site step across its Applications; settlement proves exactly one site activation per release";
export const ONE_FORUM_BUNDLE =
  "A recipe migrates at most one Forum database: it holds at most one forum-bundle step across its Applications, because candidate validation and the baseline freeze read one Forum release per deployment";

/**
 * Content recovery repairs the one content target a failed release holds
 * (4.15), resolved from its site step or else its forum-bundle step.
 */
export const ONE_CONTENT_TARGET =
  "A recipe releases at most one recoverable content target: a static-site step or a forum-bundle step, not both, because content recovery repairs one target per failed release";

const SINGLE_STEPS: Readonly<Record<string, string>> = {
  "static-site": ONE_SITE_STEP,
  "forum-bundle": ONE_FORUM_BUNDLE,
};

/**
 * The refusals for these Application steps' content steps: each kind at
 * most once, and never both kinds in one release.
 */
export function contentStepRefusals(steps: readonly { kind: string }[]) {
  const repeated = Object.entries(SINGLE_STEPS).flatMap(([kind, message]) =>
    steps.filter((step) => step.kind === kind).length > 1 ? [message] : [],
  );
  return Object.keys(SINGLE_STEPS).every((kind) =>
    steps.some((step) => step.kind === kind),
  )
    ? [...repeated, ONE_CONTENT_TARGET]
    : repeated;
}

/**
 * Argo recovery settles a failed release by reading back exactly one
 * Application, with a TRMNL release's plugin bundle
 * (`createRecoveryInspector`), and never repairs a bucket, so an ambiguous
 * plugin publication is recoverable only while it deploys no other
 * Application or static site.
 */
export const ARCHIVE_ALONE =
  "A plugin archive step's release deploys no other Application: its recovery reads back exactly one Application together with its plugin bundle";

/** The refusal when a compound's Application or site members share a release with an archive step. */
export function sharedArchiveRelease(
  members: readonly (readonly { kind: string }[])[],
) {
  return members.length > 1 &&
    members.some((steps) => steps.some((step) => step.kind === "archive"))
    ? [ARCHIVE_ALONE]
    : [];
}
