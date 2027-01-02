/**
 * Auto-sync policy divergence between a rendered root revision and the cluster.
 *
 * A release suspends children by manifest override — it rewrites each rendered
 * Application with `syncPolicy.automated.enabled: false` — and there is no
 * restore step: the declared policy comes back only because later phases
 * re-apply the un-overridden manifests. An abort between those two points
 * therefore leaves the whole tree suspended, and nothing notices, because
 * suspension is a `spec` fact while every signal the release watches (Synced,
 * Healthy, operation phase) lives in `status`. That is exactly how 63 of 64
 * Applications sat frozen for ~1.5h on 2026-08-14.
 *
 * The rendered revision already encodes the intended end state for every class
 * of Application, so one rule covers all of them: an Application the revision
 * declares with an `automated` policy must carry that same policy live.
 *
 *   - repository-chart children are patched to `{enabled:false}` at render time
 *     (application-release-policy.ts), so they are declared suspended and stay
 *     that way permanently — not a release artifact;
 *   - external-source children are restored by the exact-source batch phase;
 *   - the root Application declares its own policy and is restored by the
 *     closing full-source prune sync;
 *   - an Application declaring no `automated` policy is never touched.
 */

import {
  applicationReadiness,
  releaseTreeReadiness,
  unreadyApplicationSummaries,
} from "#cdk8s/src/argocd-application-readiness.ts";
import { deliveryEnvironment } from "#delivery-ownership";
import {
  optionalEnv,
  requireEnv,
} from "@shepherdjerred/root-scripts/lib/run.ts";
import { z } from "zod";
import { canonicalJson } from "#scripts/canonical-json.ts";
import {
  applicationLifecycle,
  getApplication,
  getApplicationManifests,
  getApplicationWithin,
  serverUrl,
} from "./argocd-application-read.ts";
import { argocdSchemas } from "./release/argocd-schemas.ts";

/** Rendered in a finding when one side declares no `automated` policy at all. */
export const AUTO_SYNC_POLICY_ABSENT = "(none)";

const SyncPolicySchema = z.record(z.string(), z.unknown()).optional();

const ApplicationPolicySchema = z.object({
  metadata: z.object({ name: z.string() }),
  spec: z.object({ syncPolicy: SyncPolicySchema }).optional(),
});

/**
 * `kind` is required so a manifest that declares none fails here rather than
 * being mistaken for "not an Application" and skipped. Skipping is right for a
 * manifest that says what it is and simply is not an Application; a manifest
 * that says nothing is a malformed root revision, which is the same judgement
 * the strict parse below makes. `RenderedResourceSchema` in `argocd.ts` already
 * requires it of this identical manifest stream.
 */
const RenderedKindSchema = z.object({ kind: z.string().min(1) });

// ArgoCD serves `items: null` rather than `[]` for an empty list, matching
// ApplicationListSchema in argocd-application-readiness.ts.
const LiveApplicationPolicyListSchema = z.object({
  items: z.array(ApplicationPolicySchema).nullish(),
});

/**
 * Describe an Application's `automated` policy as a comparable string.
 *
 * Scope is decided by the same predicate `prepareRootManifestOverride` uses —
 * presence of the `automated` key, not its truthiness — so the check and the
 * override can never disagree about which Applications are in scope.
 *
 * Comparison is by value rather than by bytes, since key order differs between
 * a rendered manifest and a live object and `canonicalJson` sorts keys. It is
 * deliberately exact: no defaulting of omitted booleans. ArgoCD was observed
 * echoing every declared `automated` block back verbatim, including
 * `{"enabled":false}`, so there is no known case where the two sides
 * legitimately spell the same policy differently. Defaulting `enabled` to true
 * when absent would be the one rule capable of silently accepting a suspended
 * Application, which is the entire failure this exists to catch. If ArgoCD ever
 * does start omitting a field, an exact comparison fails loudly and
 * investigably rather than passing quietly.
 */
function describeAutoSyncPolicy(
  syncPolicy: Record<string, unknown> | undefined,
): string {
  return syncPolicy === undefined || !Object.hasOwn(syncPolicy, "automated")
    ? AUTO_SYNC_POLICY_ABSENT
    : canonicalJson(syncPolicy["automated"]);
}

/**
 * Applications whose live auto-sync policy disagrees with the rendered
 * revision, as human-readable findings sorted by Application name.
 *
 * An Application the revision does not declare is ignored: it is a prune
 * candidate, which belongs to the release's prune phase rather than here. An
 * Application the revision declares but the cluster lacks is ignored too —
 * `releaseTreeReadiness` already reports it as missing, and duplicating that
 * would give one fault two different messages.
 */
export function autoSyncPolicyDivergences(
  renderedManifests: readonly string[],
  liveApplications: unknown,
): readonly string[] {
  const declared = new Map<string, string>();
  const seen = new Set<string>();
  for (const manifestSource of renderedManifests) {
    const parsed: unknown = JSON.parse(manifestSource);
    if (RenderedKindSchema.parse(parsed).kind !== "Application") {
      continue;
    }
    // Parsed strictly, not leniently: a rendered Application that does not fit
    // this shape is a malformed root revision, not something to skip past.
    const application = ApplicationPolicySchema.parse(parsed);
    // Checked before the absent-policy skip below, because a repeated name is
    // malformed whatever its policy says: one namespace cannot hold two
    // Applications under one name, so a revision rendering both is broken at
    // the source. Left unchecked the second silently wins, and the comparison
    // then reports agreement it reached against a policy the release never
    // declared — the same quiet wrong answer the strict parse above refuses.
    if (seen.has(application.metadata.name)) {
      throw new Error(
        `Rendered revision declares Application ${application.metadata.name} more than once`,
      );
    }
    seen.add(application.metadata.name);
    const policy = describeAutoSyncPolicy(application.spec?.syncPolicy);
    if (policy === AUTO_SYNC_POLICY_ABSENT) {
      continue;
    }
    declared.set(application.metadata.name, policy);
  }

  const live = new Map<string, string>();
  for (const application of LiveApplicationPolicyListSchema.parse(
    liveApplications,
  ).items ?? []) {
    live.set(
      application.metadata.name,
      describeAutoSyncPolicy(application.spec?.syncPolicy),
    );
  }

  const findings: string[] = [];
  for (const [name, declaredPolicy] of [...declared].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const livePolicy = live.get(name);
    if (livePolicy === undefined || livePolicy === declaredPolicy) {
      continue;
    }
    findings.push(`${name}: live ${livePolicy} declared ${declaredPolicy}`);
  }
  return findings;
}

/** Refuse to finish a release that left an Application's auto-sync policy disagreeing with the revision it just applied. */
async function assertLiveAutoSyncMatchesRelease(
  rootAppName: string,
  revision: string,
  dryRun: boolean,
): Promise<void> {
  const exactRevision = argocdSchemas.parseBuildRevision(revision);
  console.log(
    `--- argocd verify-auto-sync: ${rootAppName} at ${exactRevision}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const manifests = await getApplicationManifests(
    rootAppName,
    exactRevision,
    token,
  );
  let divergences: readonly string[] = [];
  const startedAt = Date.now();
  const configured = optionalEnv("ARGOCD_POLL_INTERVAL_MS");
  const settleBudget =
    (argocdSchemas.AUTO_SYNC_SETTLE_ATTEMPTS - 1) *
    argocdSchemas.POLL_INTERVAL_MS;
  const deadline = startedAt + settleBudget;
  let attempts = 0;
  for (;;) {
    divergences = autoSyncPolicyDivergences(
      manifests,
      await applicationLifecycle.getApplications(token),
    );
    if (divergences.length === 0) {
      console.log("live auto-sync policy matches the rendered revision");
      return;
    }
    attempts += 1;
    if (configured === null) {
      if (Date.now() >= deadline) break;
      await argocdSchemas.sleepUntilNextOperationPoll(deadline, startedAt);
    } else {
      if (attempts >= argocdSchemas.AUTO_SYNC_SETTLE_ATTEMPTS) break;
      await Bun.sleep(argocdSchemas.PollIntervalSchema.parse(configured));
    }
  }
  throw new Error(
    `Refusing to complete the ${rootAppName} release at ${exactRevision} ` +
      `because live auto-sync policy diverges from the rendered revision:\n` +
      divergences.map((divergence) => `- ${divergence}`).join("\n") +
      `\nInside a release this means the tree was left suspended and needs ` +
      `the release rerun. Run standalone, it also reports the suspension a ` +
      `concurrent release legitimately holds while it stages — check whether ` +
      `${rootAppName} has a live operation before treating it as a freeze.`,
  );
}

async function logUnreadyApplications(
  token: string,
  requireSynced: boolean,
  requirement: string,
): Promise<void> {
  try {
    const url = `${serverUrl()}/api/v1/applications`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 200) {
      for (const line of unreadyApplicationSummaries(
        await res.json(),
        requireSynced,
      )) {
        console.error(`not ${requirement}: ${line}`);
      }
    } else {
      console.error(
        `diagnostics listing failed: ${url} returned HTTP ${res.status.toString()}`,
      );
    }
  } catch (error) {
    console.error("diagnostics listing failed:", error);
  }
}

async function healthWait(
  appName: string,
  timeoutSeconds: number,
  dryRun: boolean,
  requireSynced: boolean,
): Promise<void> {
  const subcommand = requireSynced ? "tree-health-wait" : "health-wait";
  const requirement = requireSynced ? "Synced/Healthy" : "Healthy";
  console.log(
    `--- argocd ${subcommand}: ${appName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) {
    console.log(
      `DRYRUN: would wait for ArgoCD app ${appName} to be ${requirement}`,
    );
    return;
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const deadline = Date.now() + timeoutSeconds * 1000;
  let elapsed = 0;
  while (Date.now() < deadline) {
    const app = await getApplicationWithin(appName, token, deadline);
    const readiness = applicationReadiness(app, requireSynced);
    console.log(
      `Sync: ${readiness.sync || "(unknown)"}; Health: ${readiness.health || "(unknown)"} (${elapsed.toString()}/${timeoutSeconds.toString()}s)`,
    );
    if (readiness.ready) {
      console.log(`${requirement.toLowerCase()}: ${appName}`);
      return;
    }
    await Bun.sleep(argocdSchemas.POLL_INTERVAL_MS);
    elapsed += argocdSchemas.POLL_INTERVAL_MS / 1000;
  }
  await logUnreadyApplications(token, requireSynced, requirement);
  throw new Error(
    `Timeout: ${appName} did not become ${requirement} within ${timeoutSeconds.toString()}s`,
  );
}

async function releaseHealthWait(
  expectedPath: string,
  timeoutSeconds: number,
  dryRun: boolean,
): Promise<void> {
  const expected = argocdSchemas.ExpectedApplicationsSchema.parse(
    JSON.parse(await Bun.file(expectedPath).text()),
  );
  const appsRelease = expected.find((app) => app.name === "apps");
  if (appsRelease === undefined) {
    throw new Error("Expected release inventory is missing the apps revision");
  }
  const releaseRevision = appsRelease.revision;
  let published = expected.filter((app) => app.revision === releaseRevision);
  let retained = expected.filter((app) => app.revision !== releaseRevision);
  console.log(
    `--- argocd release-health-wait: ${published.length.toString()} Application(s) published at ${releaseRevision}; ${retained.length.toString()} retained at earlier revisions (reported, not blocking)`,
  );
  if (dryRun) return;
  const token = requireEnv("ARGOCD_TOKEN");
  const rootManifests = await getApplicationManifests(
    "apps",
    releaseRevision,
    token,
  );
  const delegated = new Set(
    rootManifests.flatMap((manifest) => {
      const parsed: unknown = JSON.parse(manifest);
      return deliveryEnvironment(parsed) === undefined
        ? []
        : [argocdSchemas.RenderedApplicationSchema.parse(parsed).metadata.name];
    }),
  );
  published = published.filter((app) => !delegated.has(app.name));
  retained = retained.filter((app) => !delegated.has(app.name));
  const deadline = Date.now() + timeoutSeconds * 1000;
  let latestFailures: readonly string[] = [];
  while (Date.now() < deadline) {
    const applications = await applicationLifecycle.getApplications(token);
    const readiness = releaseTreeReadiness(applications, published);
    if (readiness.ready) {
      console.log("published Applications are Synced/Healthy on this release");
      for (const failure of releaseTreeReadiness(applications, retained)
        .failures) {
        console.log(`warning (retained, not blocking): ${failure}`);
      }
      return;
    }
    latestFailures = readiness.failures;
    for (const failure of latestFailures) console.log(`not ready: ${failure}`);
    await argocdSchemas.sleepUntilNextOperationPoll(
      deadline,
      deadline - timeoutSeconds * 1000,
    );
  }
  throw new Error(
    `Release tree did not become ready: ${latestFailures.join("; ")}`,
  );
}

async function suspendRepositoryAutoSync(
  rootAppName: string,
  timeoutSeconds: number,
  dryRun: boolean,
  deps: {
    readonly revision: string | undefined;
    readonly assertExpectedAppsRevisionIsLatest: (
      revision: string,
      timeoutSeconds: number,
    ) => Promise<void>;
    readonly latestSuccessfulRevision: (
      rootAppName: string,
      rootApplication: ReturnType<
        typeof argocdSchemas.RootDeploymentHistorySchema.parse
      >,
    ) => string;
    readonly prepareRootManifestOverride: (
      manifestSource: string,
      suspendAllApplications: boolean,
    ) => {
      readonly override: {
        readonly manifest: string;
        readonly resource: {
          readonly group: string;
          readonly kind: string;
          readonly name: string;
          readonly namespace?: string;
        };
      };
      readonly suspendedApplication: string | null;
    };
    readonly batchManifestOverrides: (
      overrides: readonly {
        readonly manifest: string;
        readonly resource: {
          readonly group: string;
          readonly kind: string;
          readonly name: string;
          readonly namespace?: string;
        };
      }[],
    ) => readonly {
      readonly manifests: readonly string[];
      readonly resources: readonly {
        readonly group: string;
        readonly kind: string;
        readonly name: string;
        readonly namespace?: string;
      }[];
    }[];
    readonly syncBatch: (
      appName: string,
      timeoutSeconds: number,
      batch: {
        readonly manifests: readonly string[];
        readonly resources: readonly {
          readonly group: string;
          readonly kind: string;
          readonly name: string;
          readonly namespace?: string;
        }[];
      },
    ) => Promise<void>;
  },
): Promise<void> {
  const exactRevision =
    deps.revision === undefined
      ? undefined
      : argocdSchemas.parseBuildRevision(deps.revision);
  console.log(
    `--- argocd suspend-auto-sync: repository Applications under ${rootAppName}${dryRun ? " (dry run)" : ""}`,
  );
  if (dryRun) return;
  if (exactRevision !== undefined) {
    await deps.assertExpectedAppsRevisionIsLatest(
      exactRevision,
      timeoutSeconds,
    );
  }
  const token = requireEnv("ARGOCD_TOKEN");
  const renderedRevision =
    exactRevision ??
    deps.latestSuccessfulRevision(
      rootAppName,
      argocdSchemas.RootDeploymentHistorySchema.parse(
        await getApplication(rootAppName, token),
      ),
    );
  const manifests = await getApplicationManifests(
    rootAppName,
    renderedRevision,
    token,
  );
  const suspended = manifests.flatMap((manifestSource) => {
    const prepared = deps.prepareRootManifestOverride(manifestSource, false);
    if (prepared.suspendedApplication === null) return [];
    console.log(`suspending auto-sync: ${prepared.suspendedApplication}`);
    return [prepared.override];
  });
  const batches = deps.batchManifestOverrides(suspended);
  for (const [index, batch] of batches.entries()) {
    console.log(
      `syncing suspended Application batch ${(index + 1).toString()}/${batches.length.toString()} (${batch.manifests.length.toString()} resources)`,
    );
    await deps.syncBatch(rootAppName, timeoutSeconds, batch);
  }
}

export const autoSyncOps = {
  assertLiveAutoSyncMatchesRelease,
  healthWait,
  releaseHealthWait,
  suspendRepositoryAutoSync,
} as const;
