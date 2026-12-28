import type { ProposedChange } from "./classifier/types.ts";
import { applyCategory, flagForReview, applySplits } from "./monarch/client.ts";
import { displaySingleChange } from "./display.ts";
import { log } from "./logger.ts";

export type MonarchWriter = {
  applyCategory: typeof applyCategory;
  flagForReview: typeof flagForReview;
  applySplits: typeof applySplits;
};

const monarchWriter: MonarchWriter = {
  applyCategory,
  flagForReview,
  applySplits,
};

// "quit" means the operator asked to stop partway through. Callers must not
// continue with further mutations — notes included — on that answer.
export type ApplyOutcome = "completed" | "failed" | "quit";

export type ApplyFailure = {
  change: ProposedChange;
  cause: unknown;
};

export type ApplyReport = {
  outcome: ApplyOutcome;
  applied: ProposedChange[];
  failed: ApplyFailure[];
};

function formatApplyError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  // Monarch errors can append the full JSON response/request — strip it
  const jsonIdx = raw.indexOf('{"response":');
  return jsonIdx > 0 ? raw.slice(0, jsonIdx).replace(/[:\s]+$/, "") : raw;
}

export class ApplyIncompleteError extends Error {
  readonly failed: ApplyFailure[];

  constructor(failed: ApplyFailure[]) {
    const summary = failed
      .map(
        ({ change, cause }) =>
          `${change.merchantName} (${change.transactionId}): ${formatApplyError(cause)}`,
      )
      .join("; ");
    super(
      `Failed to apply ${String(failed.length)} change${failed.length === 1 ? "" : "s"}: ${summary}`,
    );
    this.name = "ApplyIncompleteError";
    this.failed = failed;
  }
}

export function assertApplyComplete(report: ApplyReport): void {
  if (report.failed.length > 0) {
    throw new ApplyIncompleteError(report.failed);
  }
}

export async function promptConfirm(message: string): Promise<boolean> {
  process.stderr.write(`${message} [y/N] `);
  const reader = Bun.stdin.stream().getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  const input = value
    ? new TextDecoder().decode(value).trim().toLowerCase()
    : "";
  return input === "y" || input === "yes";
}

async function promptInteractive(
  change: ProposedChange,
): Promise<"apply" | "skip" | "quit"> {
  displaySingleChange(change);
  process.stderr.write("\n  [a]pply / [s]kip / [q]uit: ");
  const reader = Bun.stdin.stream().getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  const input = value
    ? new TextDecoder().decode(value).trim().toLowerCase()
    : "s";
  if (input === "a" || input === "apply") return "apply";
  return input === "q" || input === "quit" ? "quit" : "skip";
}

async function applySingleChange(
  change: ProposedChange,
  writer: MonarchWriter,
): Promise<ApplyFailure | null> {
  try {
    if (change.type === "recategorize") {
      if (change.proposedCategoryId === change.currentCategoryId) {
        log.debug(
          `  Skipping ${change.merchantName} (already ${change.currentCategory})`,
        );
        return null;
      }
      log.info(
        `  Updating ${change.merchantName} → ${change.proposedCategory}`,
      );
      await writer.applyCategory(
        change.transactionId,
        change.proposedCategoryId,
      );
    } else if (change.type === "flag") {
      log.info(`  Flagging ${change.merchantName} for review`);
      await writer.flagForReview(change.transactionId);
    } else {
      if (change.splits === undefined || change.splits.length === 0) {
        throw new Error(
          `split change for ${change.transactionId} has no splits`,
        );
      }
      log.info(`  Splitting ${change.merchantName}`);
      // Monarch API requires split amounts to match parent transaction sign
      const sign = change.amount < 0 ? -1 : 1;
      await writer.applySplits(
        change.transactionId,
        change.splits.map((s) => ({
          amount: sign * Math.abs(s.amount),
          categoryId: s.categoryId,
          merchantName: s.itemName,
          ...(s.date === undefined || s.date === "" ? {} : { date: s.date }),
        })),
      );
    }
    return null;
  } catch (error: unknown) {
    const msg = formatApplyError(error);
    log.error(
      `  Failed to apply change for ${change.merchantName} (${change.transactionId}): ${msg}`,
    );
    return { change, cause: error };
  }
}

async function applyChangesInteractive(
  changes: ProposedChange[],
  writer: MonarchWriter,
): Promise<ApplyReport> {
  const applied: ProposedChange[] = [];
  const failed: ApplyFailure[] = [];
  for (const change of changes) {
    const action = await promptInteractive(change);
    if (action === "quit") {
      log.info(
        `Stopped. Applied ${String(applied.length)} of ${String(changes.length)} changes.`,
      );
      return { outcome: "quit", applied, failed };
    }
    if (action === "skip") continue;
    const failure = await applySingleChange(change, writer);
    if (failure === null) applied.push(change);
    else failed.push(failure);
  }
  return {
    outcome: failed.length > 0 ? "failed" : "completed",
    applied,
    failed,
  };
}

async function applyChangesBatch(
  changes: ProposedChange[],
  writer: MonarchWriter,
): Promise<ApplyReport> {
  const applied: ProposedChange[] = [];
  const failed: ApplyFailure[] = [];
  log.info("Applying changes...");
  for (const change of changes) {
    const failure = await applySingleChange(change, writer);
    if (failure === null) applied.push(change);
    else failed.push(failure);
  }
  return {
    outcome: failed.length > 0 ? "failed" : "completed",
    applied,
    failed,
  };
}

export async function applyChanges(
  changes: ProposedChange[],
  interactive: boolean,
  writer: MonarchWriter = monarchWriter,
): Promise<ApplyReport> {
  const report = interactive
    ? await applyChangesInteractive(changes, writer)
    : await applyChangesBatch(changes, writer);

  if (report.outcome === "quit") {
    return report;
  }

  if (report.failed.length > 0) {
    log.error(
      `Apply incomplete: applied ${String(report.applied.length)} changes, ${String(report.failed.length)} failed.`,
    );
  } else {
    log.info(`Done! Applied ${String(report.applied.length)} changes.`);
  }
  return report;
}

export async function applyChangesAndThen(
  changes: ProposedChange[],
  interactive: boolean,
  onComplete: () => Promise<void>,
  writer: MonarchWriter = monarchWriter,
): Promise<ApplyReport> {
  const report = await applyChanges(changes, interactive, writer);
  assertApplyComplete(report);
  if (report.outcome === "quit") {
    return report;
  }
  await onComplete();
  return report;
}
