import { createLogger } from "@shepherdjerred/otel-ts/logger";
import type { VerdictKind } from "@shepherdjerred/antispam/engine/types.ts";
import type { MailboxClientPort } from "@shepherdjerred/antispam/mailbox/client.ts";
import {
  isSpamVerdict,
  type AntispamRepository,
  type TrainingLabelRecord,
  type VerdictRecord,
} from "@shepherdjerred/antispam/store/repository.ts";

const logger = createLogger({ service: "antispam", module: "labeling" });

export type LabelApplyAction = "none" | "mark_native_spam" | "rescue_inbox";

export type LabelVerdictInput = {
  readonly verdictId: string;
  readonly trueVerdict: VerdictKind;
  readonly applyAction?: LabelApplyAction | undefined;
  readonly notes?: string | null | undefined;
  readonly labeledBy?: string | undefined;
};

export type LabelVerdictResult = {
  readonly label: TrainingLabelRecord;
  readonly verdict: VerdictRecord;
};

export async function syncMailboxAccountsToPolicies(
  mailbox: MailboxClientPort,
  repository: AntispamRepository,
): Promise<number> {
  const accounts = await mailbox.listAccounts();
  let synced = 0;
  for (const account of accounts) {
    await repository.upsertAccountPolicy({
      accountId: account.id,
      emailAddress: account.emailAddress,
      provider: account.provider,
    });
    synced += 1;
  }
  return synced;
}

export async function markVerdictAsNativeSpamAction(
  verdictId: string,
  deps: {
    readonly repository: AntispamRepository;
    readonly mailbox: MailboxClientPort;
  },
): Promise<VerdictRecord> {
  const verdict = await deps.repository.getVerdict(verdictId);
  if (verdict === null) {
    throw new Error(`Verdict not found: ${verdictId}`);
  }

  const policy = await deps.repository.getAccountPolicy(verdict.accountId);
  const idempotencyKey = `antispam:manual-spam:${verdict.mailboxMessageId}`;
  const reason = `Operator marked as spam (${verdict.verdict})`;

  const moveResult =
    deps.mailbox.markAsSpam === undefined
      ? await deps.mailbox.moveMessage({
          idempotencyKey,
          accountId: verdict.accountId,
          messageId: verdict.mailboxMessageId,
          targetFolder: policy.targetFolder,
          reason,
        })
      : await deps.mailbox.markAsSpam({
          idempotencyKey,
          accountId: verdict.accountId,
          messageId: verdict.mailboxMessageId,
          reason,
        });

  const updated = await deps.repository.updateVerdictAction(verdict.id, {
    actionStatus: "moved",
    targetFolder: "Native Spam",
    mailboxActionId: moveResult.actionId,
  });
  return updated ?? verdict;
}

export async function labelVerdictAction(
  input: LabelVerdictInput,
  deps: {
    readonly repository: AntispamRepository;
    readonly mailbox: MailboxClientPort;
    readonly undoVerdict: (verdictId: string) => Promise<VerdictRecord>;
  },
): Promise<LabelVerdictResult> {
  const existing = await deps.repository.getVerdict(input.verdictId);
  if (existing === null) {
    throw new Error(`Verdict not found: ${input.verdictId}`);
  }

  let s3RawKey: string | null = null;
  try {
    const message = await deps.mailbox.getMessage(existing.mailboxMessageId);
    s3RawKey = message?.s3RawKey ?? null;
  } catch (error: unknown) {
    logger.warn("antispam_labeling_mailbox_lookup_failed", {
      mailboxMessageId: existing.mailboxMessageId,
      error,
    });
  }

  const wasCorrection = input.trueVerdict !== existing.verdict;
  const label = await deps.repository.upsertTrainingLabel({
    verdictId: existing.id,
    mailboxMessageId: existing.mailboxMessageId,
    accountId: existing.accountId,
    trueVerdict: input.trueVerdict,
    predictedVerdict: existing.verdict,
    predictedConfidence: existing.confidence,
    wasCorrection,
    fromAddress: existing.fromAddress,
    subject: existing.subject,
    deliveredTo: existing.deliveredTo,
    excerptText: existing.excerptText,
    s3RawKey,
    notes: input.notes ?? null,
    labeledBy: input.labeledBy ?? "operator",
  });

  if (wasCorrection) {
    await deps.repository.recordFeedback({
      verdictId: existing.id,
      mailboxMessageId: existing.mailboxMessageId,
      accountId: existing.accountId,
      kind: isSpamVerdict(input.trueVerdict)
        ? "false_negative"
        : "false_positive",
      source: "manual_label",
      fromAddress: existing.fromAddress,
      subject: existing.subject,
      notes:
        input.notes ??
        `Operator labeled as ${input.trueVerdict} (was ${existing.verdict})`,
    });
  }

  let updatedVerdict = existing;
  if (input.applyAction === "mark_native_spam") {
    updatedVerdict = await markVerdictAsNativeSpamAction(existing.id, {
      repository: deps.repository,
      mailbox: deps.mailbox,
    });
  } else if (input.applyAction === "rescue_inbox") {
    updatedVerdict = await deps.undoVerdict(existing.id);
  }

  return { label, verdict: updatedVerdict };
}
