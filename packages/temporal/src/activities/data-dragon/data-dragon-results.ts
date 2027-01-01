import type {
  DataDragonUpdateInput,
  DataDragonUpdateResult,
} from "#shared/data-dragon-types.ts";
import {
  ensureGeneratedPrAutoMerge,
  getOpenDataDragonPrState,
} from "./data-dragon-pr.ts";
import { recordRun, recordAutoMergeFailure } from "./data-dragon-metrics.ts";

export function jsonLog(
  level: "info" | "warning" | "error",
  message: string,
  fields: Record<string, unknown> = {},
): void {
  console.warn(
    JSON.stringify({
      level,
      msg: message,
      component: "scout-data-dragon-update",
      ...fields,
    }),
  );
}

export function logAutoMergeFailure(
  input: DataDragonUpdateInput,
  prUrl: string,
  details: { branch: string } | { reason: "pr-already-open" },
) {
  return (error: unknown) => {
    recordAutoMergeFailure(input.mode);
    jsonLog("warning", "Data Dragon PR auto-merge setup failed", {
      ...input,
      prUrl,
      ...details,
      error: error instanceof Error ? error.message : String(error),
    });
  };
}

export function noDiffResult(
  input: DataDragonUpdateInput,
  durationSeconds: number,
  message: string,
  options: {
    reason?: "no-diff" | "formatting-only-diff";
    formattingOnlyFiles?: string[];
  } = {},
): DataDragonUpdateResult {
  const reason = options.reason ?? "no-diff";
  recordRun({
    mode: input.mode,
    outcome: "success",
    reason,
    currentVersion: input.currentVersion,
    latestVersion: input.latestVersion,
    changedFiles: 0,
    durationSeconds,
  });
  jsonLog("info", message, { ...input, durationSeconds });
  return {
    ...input,
    changedFiles: [],
    branchName: undefined,
    commitHash: undefined,
    prUrl: undefined,
    outcome: "skipped",
    reason,
    ...(options.formattingOnlyFiles !== undefined &&
    options.formattingOnlyFiles.length > 0
      ? { formattingOnlyFiles: options.formattingOnlyFiles }
      : {}),
  };
}

export async function checkExistingOpenDataDragonPr(params: {
  repoSlug: string;
  input: DataDragonUpdateInput;
  githubToken: string;
  start: number;
}): Promise<{
  skipped?: DataDragonUpdateResult;
  existingPrState: Awaited<
    ReturnType<typeof getOpenDataDragonPrState>
  >["state"];
}> {
  const { repoSlug, input, githubToken, start } = params;
  const { prUrl: existingPrUrl, state: existingPrState } =
    await getOpenDataDragonPrState({
      repoSlug,
      latestVersion: input.latestVersion,
      token: githubToken,
    });
  const existingPrNeedsRefresh =
    existingPrState !== undefined &&
    existingPrState.mergeBaseRefOid !== existingPrState.mainRefOid;
  if (existingPrUrl !== undefined && !existingPrNeedsRefresh) {
    const autoMergeConfigured = await ensureGeneratedPrAutoMerge({
      repoSlug,
      prUrl: existingPrUrl,
      headSha: existingPrState.headRefOid,
      token: githubToken,
      onFailure: logAutoMergeFailure(input, existingPrUrl, {
        reason: "pr-already-open",
      }),
    });
    const durationSeconds = (Date.now() - start) / 1000;
    recordRun({
      mode: input.mode,
      outcome: "skipped",
      reason: "pr-already-open",
      currentVersion: input.currentVersion,
      latestVersion: input.latestVersion,
      durationSeconds,
    });
    jsonLog("info", "Data Dragon update skipped; PR already open", {
      ...input,
      prUrl: existingPrUrl,
      durationSeconds,
    });
    return {
      existingPrState,
      skipped: {
        ...input,
        changedFiles: [],
        branchName: undefined,
        commitHash: undefined,
        prUrl: existingPrUrl,
        outcome: "skipped",
        reason: "pr-already-open",
        autoMergeConfigured,
      },
    };
  }
  if (existingPrNeedsRefresh) {
    jsonLog("warning", "Refreshing stale Data Dragon PR from current main", {
      ...input,
      prUrl: existingPrUrl,
    });
  }
  return { existingPrState };
}
