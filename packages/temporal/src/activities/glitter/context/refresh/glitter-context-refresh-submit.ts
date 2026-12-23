import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import { openSeasonRefreshPr } from "#activities/scout/scout-season-refresh-git.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import { log } from "#observability/log.ts";
import type { GenerationBudgetSummary } from "./glitter-context-refresh-budget.ts";

export async function submitGlitterContextRefreshPr(
  input: {
    prUrl: string;
    commitHash: string;
    githubToken: string;
  },
  submit: typeof submitProducer = submitProducer,
): Promise<boolean> {
  try {
    return await submit({
      producer: "glitter-context",
      pr: input.prUrl,
      githubToken: input.githubToken,
      headSha: input.commitHash,
    });
  } catch (error: unknown) {
    log(
      "warning",
      "Failed to submit Glitter context refresh PR to Hub Merge Queue; preserving PR for manual review",
      {
        prUrl: input.prUrl,
        commitHash: input.commitHash,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return false;
  }
}

export async function publishGlitterContextRefreshPr(input: {
  repoDir: string;
  tempDir: string;
  branch: string;
  repoSlug: string;
  mainBranch: string;
  snapshotSha256: string;
  refreshedPeopleCount: number;
  skippedPeople: readonly { personId: string; reason: string }[];
  relationshipProposalCount: number;
  generation: GenerationBudgetSummary;
  files: readonly string[];
}): Promise<{ commitHash: string; prUrl: string }> {
  const { token } = await createGitHubAppInstallationToken();
  const title = "chore(glitter-context): refresh verified Discord context";
  const body = [
    "Automated weekly Glitter context refresh from Temporal.",
    "",
    `Verified snapshot: \`${input.snapshotSha256}\``,
    `Style cards refreshed: ${String(input.refreshedPeopleCount)}`,
    // A reviewer has to be told which people this PR does NOT refresh;
    // otherwise a silently skipped card looks like one with no new evidence.
    ...(input.skippedPeople.length === 0
      ? []
      : [
          `Style cards skipped: ${String(input.skippedPeople.length)}`,
          ...input.skippedPeople.map(
            (skipped) => `- \`${skipped.personId}\`: ${skipped.reason}`,
          ),
        ]),
    `Relationship updates proposed: ${String(input.relationshipProposalCount)}`,
    `Uncached generation cost: $${input.generation.actualUncachedCostUsd.toFixed(4)} / $${input.generation.maxUncachedCostUsd.toFixed(2)}`,
    `Generation cache: ${String(input.generation.cacheHits)} hits, ${String(input.generation.cacheMisses)} misses`,
    "",
    "The model received only bounded, attachment-free, mention-free,",
    "URL-free corpus samples. Relationship changes cite exact message IDs.",
    "Submitted automatically to Hub Merge Queue once required checks pass.",
    "",
    "Changed files:",
    ...input.files.map((file) => `- \`${file}\``),
  ].join("\n");
  const { commitHash, prUrl } = await openSeasonRefreshPr({
    repoDir: input.repoDir,
    tempDir: input.tempDir,
    branch: input.branch,
    title,
    body,
    files: input.files,
    ghToken: token,
    repoSlug: input.repoSlug,
    mainBranch: input.mainBranch,
  });
  await submitGlitterContextRefreshPr({
    prUrl,
    commitHash,
    githubToken: token,
  });
  return { commitHash, prUrl };
}
