import { classifyFeedbackFromMove } from "@shepherdjerred/antispam/engine/pipeline.ts";
import type { FeedbackKind } from "@shepherdjerred/antispam/engine/types.ts";
import type { MailboxClientPort } from "@shepherdjerred/antispam/mailbox/client.ts";
import type { MailboxEvent } from "@shepherdjerred/antispam/mailbox/schemas.ts";
import type {
  AntispamRepository,
  VerdictRecord,
} from "@shepherdjerred/antispam/store/repository.ts";

export type FeedbackHandlerDeps = {
  readonly repository: AntispamRepository;
  readonly mailbox: MailboxClientPort;
  readonly now: () => Date;
};

export type MoveFeedbackResult =
  | {
      readonly handled: true;
      readonly kind: "feedback";
      readonly feedbackKind: FeedbackKind;
    }
  | {
      readonly handled: false;
      readonly reason: string;
    };

type ValidMoveFields = {
  readonly messageId: string;
  readonly fromFolderPath: string;
  readonly toFolderPath: string;
};

function extractMoveFields(event: MailboxEvent): ValidMoveFields | null {
  const { messageId, fromFolderPath, toFolderPath } = event;
  if (
    messageId === null ||
    messageId === undefined ||
    fromFolderPath === null ||
    fromFolderPath === undefined ||
    toFolderPath === null ||
    toFolderPath === undefined
  ) {
    return null;
  }
  return { messageId, fromFolderPath, toFolderPath };
}

async function resolveMoveMetadata(
  messageId: string,
  existingVerdict: VerdictRecord | null,
  mailbox: MailboxClientPort,
): Promise<{ readonly fromAddress: string; readonly subject: string }> {
  if (existingVerdict !== null) {
    return {
      fromAddress: existingVerdict.fromAddress,
      subject: existingVerdict.subject,
    };
  }
  const message = await mailbox.getMessage(messageId);
  return {
    fromAddress: message?.fromAddress ?? "",
    subject: message?.subject ?? "",
  };
}

async function applyFalsePositiveRescue(
  params: {
    readonly accountId: string;
    readonly messageId: string;
    readonly fromFolderPath: string;
    readonly toFolderPath: string;
    readonly fromAddress: string;
    readonly existingVerdict: VerdictRecord | null;
  },
  deps: FeedbackHandlerDeps,
): Promise<void> {
  await deps.repository.markRescued({
    mailboxMessageId: params.messageId,
    accountId: params.accountId,
    fromAddress: params.fromAddress,
    reason: `User moved message from ${params.fromFolderPath} to ${params.toFolderPath}`,
    rescuedAt: deps.now(),
  });

  if (params.existingVerdict === null) {
    return;
  }

  await deps.repository.updateVerdictAction(params.existingVerdict.id, {
    actionStatus: "rescued",
    targetFolder: params.toFolderPath,
  });

  if (params.existingVerdict.deliveredTo !== null) {
    await deps.repository.incrementAliasStats(
      params.accountId,
      params.existingVerdict.deliveredTo,
      false,
      true,
    );
  }
}

export async function handleMessageMovedEvent(
  event: MailboxEvent,
  deps: FeedbackHandlerDeps,
): Promise<MoveFeedbackResult> {
  const move = extractMoveFields(event);
  if (move === null) {
    return { handled: false, reason: "incomplete_move_event" };
  }

  const policy = await deps.repository.getAccountPolicy(event.accountId);
  const feedbackKind = classifyFeedbackFromMove({
    fromFolderPath: move.fromFolderPath,
    toFolderPath: move.toFolderPath,
    targetSpamFolder: policy.targetFolder,
  });
  if (feedbackKind === null) {
    return { handled: false, reason: "move_not_feedback" };
  }

  const existingVerdict = await deps.repository.getVerdictByMessageId(
    move.messageId,
  );
  if (
    feedbackKind === "false_negative" &&
    existingVerdict?.actionStatus === "moved" &&
    existingVerdict.mailboxActionId !== null
  ) {
    return { handled: false, reason: "classifier_generated_move" };
  }

  const { fromAddress, subject } = await resolveMoveMetadata(
    move.messageId,
    existingVerdict,
    deps.mailbox,
  );

  await deps.repository.recordFeedback({
    verdictId: existingVerdict?.id ?? null,
    mailboxMessageId: move.messageId,
    accountId: event.accountId,
    kind: feedbackKind,
    source: "folder_move",
    fromAddress,
    subject,
    notes: `Moved from ${move.fromFolderPath} to ${move.toFolderPath}`,
  });

  if (feedbackKind === "false_positive") {
    await applyFalsePositiveRescue(
      {
        accountId: event.accountId,
        messageId: move.messageId,
        fromFolderPath: move.fromFolderPath,
        toFolderPath: move.toFolderPath,
        fromAddress,
        existingVerdict,
      },
      deps,
    );
  }

  return { handled: true, kind: "feedback", feedbackKind };
}

export async function undoVerdictAction(
  verdictId: string,
  deps: FeedbackHandlerDeps,
): Promise<VerdictRecord> {
  const verdict = await deps.repository.getVerdict(verdictId);
  if (verdict === null) {
    throw new Error(`Verdict not found: ${verdictId}`);
  }

  const moveResult = await deps.mailbox.moveMessage({
    idempotencyKey: `antispam:undo:${verdict.id}`,
    accountId: verdict.accountId,
    messageId: verdict.mailboxMessageId,
    targetFolder: "INBOX",
    reason: "Operator undo verdict",
  });

  await deps.repository.markRescued({
    mailboxMessageId: verdict.mailboxMessageId,
    accountId: verdict.accountId,
    fromAddress: verdict.fromAddress,
    reason: "Operator undo verdict",
    rescuedAt: deps.now(),
  });

  await deps.repository.recordFeedback({
    verdictId: verdict.id,
    mailboxMessageId: verdict.mailboxMessageId,
    accountId: verdict.accountId,
    kind: "false_positive",
    source: "operator_undo",
    fromAddress: verdict.fromAddress,
    subject: verdict.subject,
    notes: "Operator undid verdict and moved message back to INBOX",
  });

  const updated = await deps.repository.updateVerdictAction(verdict.id, {
    actionStatus: "undone",
    targetFolder: "INBOX",
    mailboxActionId: moveResult.actionId,
  });

  if (verdict.deliveredTo !== null) {
    await deps.repository.incrementAliasStats(
      verdict.accountId,
      verdict.deliveredTo,
      false,
      true,
    );
  }

  return updated ?? verdict;
}
