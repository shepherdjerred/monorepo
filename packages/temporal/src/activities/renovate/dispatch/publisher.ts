import { createHash } from "node:crypto";
import {
  type openSeasonRefreshPr,
  runCommand,
} from "#activities/scout/scout-season-refresh-git.ts";
import type {
  RenovateBundlePublication,
  VerifiedRenovateBundle,
} from "#activities/renovate/bundle.ts";
import type { withRenovatePublicationCheckout } from "#activities/renovate/bundle-publication-checkout.ts";
import { BUNDLE_DIFF_OPTIONS } from "#activities/renovate/bundle-verify.ts";
import { observePullRequest } from "#activities/renovate/dispatch-state.ts";
import { failedPullRequests } from "./landing.ts";
import {
  currentMainReverificationReason,
  type mainOverlapScope,
} from "./main-overlap.ts";
import {
  MAIN_BRANCH,
  type RenovateGitHub,
} from "#activities/renovate/publication.ts";
import type { DispatchRecord } from "#activities/renovate/store.ts";

type OpenedPullRequest = Awaited<ReturnType<typeof openSeasonRefreshPr>>;
export type WithPublicationCheckout = typeof withRenovatePublicationCheckout<
  OpenedPullRequest | { stale: string }
>;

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
    `- Verified on \`${bundle.baseSha}\`, which stays the parent of this commit. Later main commits did not overlap the bundle at publication.`,
  ].join("\n");
  return { branch, title, body };
}

export async function verifyCommittedBundle(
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

type PublishContext = {
  record: DispatchRecord;
  save: () => Promise<void>;
  clock: () => number;
  github: RenovateGitHub;
  canPublish: () => Promise<boolean>;
  openPr: typeof openSeasonRefreshPr;
  withPublicationCheckout: WithPublicationCheckout;
  verifyCommit: typeof verifyCommittedBundle;
  overlapScope: typeof mainOverlapScope;
};

export async function publishVerifiedBundle(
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
  const failed = failedPullRequests(record);
  const open = await github.openWorkPaths(failed);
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
    async (checkout) => {
      const mainOverlap = await ctx.overlapScope({
        baseSha,
        changedFiles,
        candidates: bundle.candidates,
        repoDir: checkout.repoDir,
        git: (args, options) => runCommand(args, { ...options, signal }),
      });
      const verified = { baseSha, mainOverlap };
      const stale = await currentMainReverificationReason(github, verified);
      if (stale !== undefined) return { stale };
      return await ctx.openPr({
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
          const currentOpen = await github.openWorkPaths(failed);
          if (
            !(await ctx.canPublish()) ||
            changedFiles.some((path) => currentOpen.has(path))
          ) {
            throw new Error("Dependency bundle admission changed before push");
          }
          const moved = await currentMainReverificationReason(github, verified);
          if (moved !== undefined)
            throw new Error(
              `Dependency bundle admission changed before push. ${moved}`,
            );
          record.value.publications[metadata.branch] = {
            ...metadata,
            headSha,
            baseSha,
            mainOverlap,
            plannedAt: new Date(clock()).toISOString(),
            files: [...changedFiles],
            candidates: bundle.candidates,
            woodpeckerSeen: false,
          };
          await save();
        },
      });
    },
  );
  if ("stale" in opened) return { status: "queued", reason: opened.stale };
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
