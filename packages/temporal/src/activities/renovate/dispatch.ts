import { createHash } from "node:crypto";
import {
  isRenovateUpdateEligible,
  RENOVATE_MAX_SCAN_AGE_MS,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod/v4";
import {
  openSeasonRefreshPr,
  runCommand,
} from "#activities/scout/scout-season-refresh-git.ts";
import { renovatePublishingEnabled } from "#config/renovate-publishing.ts";
import { readLatestRenovateEnrichment } from "#activities/ops/renovate-delta/s3-cache.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import {
  executeRenovateBundle,
  type RenovateBundlePublication,
  type RenovateBundleResult,
  type VerifiedRenovateBundle,
} from "./bundle.ts";
import { withRenovatePublicationCheckout } from "./bundle-publication-checkout.ts";
import { BUNDLE_DIFF_OPTIONS } from "./bundle-verify.ts";
import {
  candidatesForDispatch,
  createDispatchSave,
  needsPublicationReconciliation,
  observePullRequest,
  pruneDispatch,
  reconcilePublications,
  recordDisposition,
} from "./dispatch-state.ts";
import {
  createRenovateGitHub,
  hasWoodpeckerReceipt,
  MAIN_BRANCH,
  woodpeckerAdmissionAvailable,
  type RenovateGitHub,
} from "./publication.ts";
import { createRenovateStore, type DispatchRecord } from "./store.ts";
import { hasManualOnlyTarget } from "./manual-only.ts";

const log = createStructuredLogger("renovate.dispatch");
const mainChangedReason =
  "Main changed during verification. The bundle will be reverified.";

type WithPublicationCheckout = typeof withRenovatePublicationCheckout<
  Awaited<ReturnType<typeof openSeasonRefreshPr>>
>;

const DispatchInputSchema = z.strictObject({ preview: z.boolean().optional() });
export type RenovateDispatchInput = z.infer<typeof DispatchInputSchema>;
type DispatchDependencies = {
  store?: Pick<
    ReturnType<typeof createRenovateStore>,
    "readRanking" | "readDispatch" | "writeDispatch"
  >;
  github?: () => Promise<RenovateGitHub>;
  execute?: typeof executeRenovateBundle;
  openPr?: typeof openSeasonRefreshPr;
  withPublicationCheckout?: WithPublicationCheckout;
  verifyCommit?: typeof verifyCommittedBundle;
  hasRoom?: typeof woodpeckerAdmissionAvailable;
  hasReceipt?: typeof hasWoodpeckerReceipt;
  enabled?: typeof renovatePublishingEnabled;
  readEnrichment?: typeof readLatestRenovateEnrichment;
  now?: () => number;
};

function cell(value: string): string {
  return value
    .replaceAll(/[\r\n]/gu, " ")
    .replaceAll("|", String.raw`\|`)
    .replaceAll("<", "&lt;")
    .replaceAll("@", "&#64;");
}

function bundleMetadata(bundle: VerifiedRenovateBundle) {
  const names = bundle.candidates
    .map(({ name }) => name.replaceAll(/[\r\n]/gu, " "))
    .join(", ");
  const title = `chore(deps): update ${names}`.slice(0, 180);
  const identity = JSON.stringify([
    bundle.baseSha,
    bundle.diffSha256,
    bundle.candidateIds.toSorted(),
  ]);
  const branch = `chore/renovate-bundle-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`;
  const table = bundle.candidates.flatMap(({ targets }) =>
    targets.map((target) => {
      const before =
        target.currentDigest ?? target.currentValue ?? "unresolved";
      return `| ${cell(target.packageName)} | ${cell(before)} | ${cell(target.digest ?? target.targetValue)} | ${cell(target.filePath)} |`;
    }),
  );
  const body = [
    "## Why",
    ...bundle.candidates.map(
      ({ name, rationale }) => `- ${cell(name)} — ${cell(rationale)}`,
    ),
    "\n## What",
    "| Dependency | Before | After | Location |",
    "| --- | --- | --- | --- |",
    ...table,
    "\n## Demo",
    bundle.demo,
    "\n## Verification",
    bundle.verificationSummary,
  ].join("\n");
  return { branch, title, body };
}

async function verifyCommittedBundle(
  bundle: Pick<VerifiedRenovateBundle, "baseSha" | "diffSha256" | "signal"> & {
    repoDir: string;
  },
  sha: string,
): Promise<void> {
  const diff = await runCommand(
    ["git", "diff", ...BUNDLE_DIFF_OPTIONS, bundle.baseSha, sha, "--"],
    { cwd: bundle.repoDir, signal: bundle.signal, trimStdout: false },
  );
  if (createHash("sha256").update(diff).digest("hex") !== bundle.diffSha256) {
    throw new Error(
      "The prepared commit no longer matches the verified bundle diff",
    );
  }
}

async function admissionHold(input: {
  preview: boolean;
  enabled: boolean;
  awaitingReceipt: boolean;
  candidates: number;
  hasRoom: typeof woodpeckerAdmissionAvailable;
}): Promise<string | undefined> {
  if (input.preview || input.candidates === 0) return;
  if (!input.enabled) return "Publishing is paused by the Temporal flag.";
  if (input.awaitingReceipt)
    return "Waiting for Woodpecker to acknowledge a previously submitted bundle.";
  return (await input.hasRoom()) ? undefined : "Woodpecker is at capacity.";
}

type PublishContext = {
  record: DispatchRecord;
  save: () => Promise<void>;
  clock: () => number;
  github: RenovateGitHub;
  canPublish: () => Promise<boolean>;
  openPr: typeof openSeasonRefreshPr;
  withPublicationCheckout: WithPublicationCheckout;
  verifyCommit: typeof verifyCommittedBundle;
};

async function publishVerifiedBundle(
  ctx: PublishContext,
  bundle: VerifiedRenovateBundle,
): Promise<RenovateBundlePublication> {
  const { github, record, clock, save } = ctx;
  if (!(await ctx.canPublish()))
    return {
      status: "queued",
      reason:
        "Publishing is paused or Woodpecker reached capacity during verification.",
    };
  if ((await github.branchHead(MAIN_BRANCH)) !== bundle.baseSha)
    return { status: "queued", reason: mainChangedReason };
  const open = await github.openWorkPaths();
  if (bundle.changedFiles.some((path) => open.has(path)))
    return {
      status: "queued",
      reason: "Open work overlaps the verified bundle.",
    };
  const metadata = bundleMetadata(bundle);
  if ((await github.branchHead(metadata.branch)) !== undefined)
    return {
      status: "queued",
      reason:
        "The exact bundle branch already exists. Inspect its publication receipt.",
    };
  const { baseSha, patch, diffSha256, changedFiles, signal } = bundle;
  const opened = await ctx.withPublicationCheckout(
    {
      baseSha,
      patch,
      diffSha256,
      changedFiles,
      repoUrl: `https://github.com/${github.slug}.git`,
      signal,
    },
    (checkout) =>
      ctx.openPr({
        ...metadata,
        ...checkout,
        commitBody: metadata.body,
        files: changedFiles,
        ghToken: github.token,
        repoSlug: github.slug,
        mainBranch: MAIN_BRANCH,
        signal,
        beforePush: async (headSha) => {
          await ctx.verifyCommit(
            { baseSha, diffSha256, signal, repoDir: checkout.repoDir },
            headSha,
          );
          const currentOpen = await github.openWorkPaths();
          if (
            !(await ctx.canPublish()) ||
            changedFiles.some((path) => currentOpen.has(path)) ||
            (await github.branchHead(MAIN_BRANCH)) !== baseSha
          ) {
            throw new Error("Dependency bundle admission changed before push");
          }
          record.value.publications[metadata.branch] = {
            ...metadata,
            headSha,
            baseSha,
            plannedAt: new Date(clock()).toISOString(),
            files: [...changedFiles],
            candidates: bundle.candidates,
            woodpeckerSeen: false,
          };
          await save();
        },
      }),
  );
  if (opened === undefined)
    return { status: "queued", reason: mainChangedReason };
  const publication = record.value.publications[metadata.branch];
  if (publication?.headSha !== opened.commitHash)
    throw new Error("GitHub published without a matching bundle intent");
  const pr = await github.findPullRequest(publication);
  if (pr?.url !== opened.prUrl || pr.headSha !== opened.commitHash)
    throw new Error("Matching bundle PR readback is pending");
  observePullRequest(record, publication, pr, clock());
  await save();
  return {
    status: "published",
    prUrl: pr.url,
    prNumber: pr.number,
    headSha: pr.headSha,
  };
}

function recordAttempt(
  record: DispatchRecord,
  result: RenovateBundleResult,
  now: number,
): void {
  for (const disposition of result.dispositions) {
    recordDisposition(
      record,
      disposition.id,
      {
        status: disposition.status === "reserved" ? "queued" : "blocked",
        reason: disposition.reason,
        ...(disposition.status === "oversized" ? { revisedEffort: "l" } : {}),
      },
      now,
    );
  }
  if (result.publication?.status !== "queued") return;
  for (const id of result.candidateIds)
    recordDisposition(
      record,
      id,
      { status: "queued", reason: result.publication.reason },
      now,
    );
}

function dispatchServices(deps: DispatchDependencies) {
  return {
    clock: deps.now ?? Date.now,
    store: deps.store ?? createRenovateStore(),
    connectGitHub: deps.github ?? createRenovateGitHub,
    execute: deps.execute ?? executeRenovateBundle,
    openPr: deps.openPr ?? openSeasonRefreshPr,
    withPublicationCheckout:
      deps.withPublicationCheckout ?? withRenovatePublicationCheckout,
    verifyCommit: deps.verifyCommit ?? verifyCommittedBundle,
    hasRoom: deps.hasRoom ?? woodpeckerAdmissionAvailable,
    hasReceipt: deps.hasReceipt ?? hasWoodpeckerReceipt,
    isEnabled: deps.enabled ?? renovatePublishingEnabled,
  };
}

export async function dispatchRenovateBundle(
  request: RenovateDispatchInput = {},
  deps: DispatchDependencies = {},
) {
  const preview = DispatchInputSchema.parse(request).preview === true;
  const {
    clock,
    store,
    connectGitHub,
    execute,
    openPr,
    withPublicationCheckout,
    verifyCommit,
    hasRoom,
    hasReceipt,
    isEnabled,
  } = dispatchServices(deps);
  const now = clock();
  const [snapshot, record] = await Promise.all([
    store.readRanking(),
    store.readDispatch(),
  ]);
  const fresh =
    snapshot !== undefined &&
    now - Date.parse(snapshot.scannedAt) <= RENOVATE_MAX_SCAN_AGE_MS;
  const enabled = !preview && (await isEnabled());
  const canPublish = async () => (await isEnabled()) && (await hasRoom());
  const hasPublicationsToReconcile = Object.values(
    record.value.publications,
  ).some((publication) => needsPublicationReconciliation(publication));
  const hasCandidates =
    fresh && candidatesForDispatch(snapshot, record, now).length > 0;
  const needsGitHub =
    !preview && (hasPublicationsToReconcile || (enabled && hasCandidates));
  const github = needsGitHub ? await connectGitHub() : undefined;
  const save = createDispatchSave(store, record, preview);
  const awaitingReceipt =
    github === undefined
      ? false
      : await reconcilePublications({
          record,
          github,
          canPublish,
          stillEligible: (publication) =>
            fresh &&
            publication.candidates.every(({ id }) =>
              snapshot.candidates.some(
                (candidate) =>
                  candidate.id === id &&
                  !hasManualOnlyTarget(candidate) &&
                  isRenovateUpdateEligible(candidate, now),
              ),
            ),
          hasReceipt,
          now,
          save,
        });
  if (!fresh) {
    await save();
    return { outcome: "no-fresh-ranking" as const };
  }
  pruneDispatch(record, snapshot, now);
  const candidates = candidatesForDispatch(snapshot, record, now);
  const hold = await admissionHold({
    preview,
    enabled,
    awaitingReceipt,
    candidates: candidates.length,
    hasRoom,
  });
  if (hold !== undefined) {
    for (const { id } of candidates)
      recordDisposition(record, id, { status: "queued", reason: hold }, now);
    await save();
    return { outcome: "queued" as const, reason: hold };
  }
  if (candidates.length === 0) {
    await save();
    return { outcome: "idle" as const };
  }
  const reservedPaths = (await github?.openWorkPaths()) ?? new Set<string>();
  const enrichmentByCandidate = await (
    deps.readEnrichment ?? readLatestRenovateEnrichment
  )(snapshot).catch(() => {
    log("warning", "Release-note summaries are unavailable for this bundle");
    return {};
  });
  const result = await execute(
    {
      candidates,
      reservedPaths: [...reservedPaths],
      rankedBaseSha: snapshot.baseSha,
      enrichmentByCandidate,
    },
    (bundle) => {
      if (github === undefined)
        return Promise.resolve({
          status: "queued",
          reason: "Preview verified the bundle locally.",
        });
      return publishVerifiedBundle(
        {
          record,
          save,
          clock,
          github,
          canPublish,
          openPr,
          withPublicationCheckout,
          verifyCommit,
        },
        bundle,
      );
    },
  );
  recordAttempt(record, result, clock());
  await save();
  return {
    outcome: preview ? ("preview" as const) : ("processed" as const),
    result,
  };
}
