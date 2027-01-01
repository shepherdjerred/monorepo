import { createLogger } from "@shepherdjerred/otel-ts/logger";
import {
  extractDomain,
  extractEmailAddress,
} from "@shepherdjerred/antispam/engine/header-utils.ts";
import { classifyAndRouteEmail } from "@shepherdjerred/antispam/engine/pipeline.ts";
import type {
  FeedbackKind,
  IncomingEmail,
  ModelClassifyFn,
  PipelineContext,
  PipelineRuntimeFlags,
  PipelineVerdict,
} from "@shepherdjerred/antispam/engine/types.ts";
import type { MailboxClientPort } from "@shepherdjerred/antispam/mailbox/client.ts";
import {
  toIncomingEmail,
  type MailboxEvent,
} from "@shepherdjerred/antispam/mailbox/schemas.ts";
import {
  DEFAULT_CONSUMER_ID,
  isSpamVerdict,
  type AntispamRepository,
  type RuleRecord,
  type VerdictRecord,
} from "@shepherdjerred/antispam/store/repository.ts";
import {
  handleMessageMovedEvent,
  undoVerdictAction,
} from "./feedback-handler.ts";
import {
  labelVerdictAction,
  markVerdictAsNativeSpamAction,
  syncMailboxAccountsToPolicies,
  type LabelVerdictInput,
} from "./labeling.ts";
import { MailboxSentIndex } from "./sent-index.ts";

const logger = createLogger({ service: "antispam", module: "processor" });
const DEFAULT_SPRAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EXCERPT_RETENTION_DAYS = 30;

export type AntispamProcessorOptions = {
  readonly repository: AntispamRepository;
  readonly mailbox: MailboxClientPort;
  readonly getFlags: () => Promise<PipelineRuntimeFlags>;
  readonly classifyWithModel?: ModelClassifyFn | undefined;
  readonly consumerId?: string | undefined;
  readonly sprayWindowMs?: number | undefined;
  readonly excerptRetentionDays?: number | undefined;
  readonly now?: (() => Date) | undefined;
  readonly isSentRecipient?:
    | ((accountId: string, fromAddress: string) => Promise<boolean> | boolean)
    | undefined;
  readonly isRepliedThread?:
    | ((
        accountId: string,
        inReplyTo: string | null | undefined,
        referencesHeader: string | null | undefined,
      ) => Promise<boolean> | boolean)
    | undefined;
};

export type ProcessEventResult =
  | {
      readonly handled: true;
      readonly kind: "verdict";
      readonly verdict: VerdictRecord;
    }
  | {
      readonly handled: true;
      readonly kind: "feedback";
      readonly feedbackKind: FeedbackKind;
    }
  | {
      readonly handled: false;
      readonly reason: string;
    };

export type ReconcileResult = {
  readonly processed: number;
  readonly lastEventSeq: bigint;
  readonly verdictsCreated: number;
  readonly feedbackRecorded: number;
};
export type MaintenanceResult = {
  readonly prunedExcerpts: number;
  readonly cutoff: string;
};
export type BackfillResult = {
  readonly scanned: number;
  readonly classified: number;
  readonly skipped: number;
};
export type RescueAndAllowResult = {
  readonly verdict: VerdictRecord;
  readonly rule: RuleRecord;
};

export class AntispamProcessor {
  private readonly repository: AntispamRepository;
  private readonly mailbox: MailboxClientPort;
  private readonly getFlags: () => Promise<PipelineRuntimeFlags>;
  private readonly classifyWithModel: ModelClassifyFn | undefined;
  private readonly consumerId: string;
  private readonly sprayWindowMs: number;
  private readonly excerptRetentionDays: number;
  private readonly now: () => Date;
  private readonly isSentRecipient: (
    accountId: string,
    fromAddress: string,
  ) => Promise<boolean> | boolean;
  private readonly isRepliedThread: (
    accountId: string,
    inReplyTo: string | null | undefined,
    referencesHeader: string | null | undefined,
  ) => Promise<boolean> | boolean;

  constructor(options: AntispamProcessorOptions) {
    this.repository = options.repository;
    this.mailbox = options.mailbox;
    this.getFlags = options.getFlags;
    this.classifyWithModel = options.classifyWithModel;
    this.consumerId = options.consumerId ?? DEFAULT_CONSUMER_ID;
    this.sprayWindowMs = options.sprayWindowMs ?? DEFAULT_SPRAY_WINDOW_MS;
    this.excerptRetentionDays =
      options.excerptRetentionDays ?? DEFAULT_EXCERPT_RETENTION_DAYS;
    this.now = options.now ?? (() => new Date());
    const sentIndex =
      options.isSentRecipient !== undefined &&
      options.isRepliedThread !== undefined
        ? null
        : new MailboxSentIndex({ mailbox: this.mailbox, now: this.now });
    this.isSentRecipient =
      options.isSentRecipient ??
      ((accountId, fromAddress) =>
        sentIndex?.isSentRecipient(accountId, fromAddress) ?? false);
    this.isRepliedThread =
      options.isRepliedThread ??
      ((accountId, inReplyTo, referencesHeader) =>
        sentIndex?.isRepliedThread(accountId, inReplyTo, referencesHeader) ??
        false);
  }

  private async buildContext(accountId: string): Promise<PipelineContext> {
    const [accountPolicy, rules] = await Promise.all([
      this.repository.getAccountPolicy(accountId),
      this.repository.listRules(),
    ]);
    const spraySince = () =>
      new Date(this.now().getTime() - this.sprayWindowMs);
    return {
      accountPolicy,
      rules,
      isRescued: (mailboxMessageId) =>
        this.repository.isRescued(mailboxMessageId),
      isSentRecipient: this.isSentRecipient,
      isRepliedThread: this.isRepliedThread,
      getSprayHits: (fingerprint) =>
        this.repository.listDistinctSprayAliases(fingerprint, spraySince()),
      getRecentFeedback: (acctId, limit) =>
        this.repository.listRecentFeedback(limit ?? 10, acctId),
      ...(this.classifyWithModel === undefined
        ? {}
        : { classifyWithModel: this.classifyWithModel }),
    };
  }

  private async persistVerdictAndSignals(
    pipelineVerdict: PipelineVerdict,
    email: IncomingEmail,
    fallbackEmailAddress: string,
  ): Promise<VerdictRecord> {
    const saved = await this.repository.saveVerdict({
      accountId: pipelineVerdict.accountId,
      mailboxMessageId: pipelineVerdict.mailboxMessageId,
      mailboxEventSeq: pipelineVerdict.mailboxEventSeq,
      stage: pipelineVerdict.stage,
      tierUsed: pipelineVerdict.tierUsed,
      verdict: pipelineVerdict.verdict,
      confidence: pipelineVerdict.confidence,
      category: pipelineVerdict.category,
      reason: pipelineVerdict.reason,
      modelId: pipelineVerdict.modelId,
      actionStatus: pipelineVerdict.actionStatus,
      targetFolder: pipelineVerdict.targetFolder,
      mailboxActionId: pipelineVerdict.mailboxActionId,
      aliasClass: pipelineVerdict.aliasClass,
      deliveredTo: pipelineVerdict.deliveredTo,
      fromAddress: pipelineVerdict.fromAddress,
      subject: pipelineVerdict.subject,
      excerptText: pipelineVerdict.excerptText,
      pitchIndicators: pipelineVerdict.pitchIndicators,
      obfuscationFlags: pipelineVerdict.obfuscationFlags,
      authSummary: pipelineVerdict.authSummary,
    });

    if (pipelineVerdict.deliveredTo !== null) {
      await this.repository.incrementAliasStats(
        pipelineVerdict.accountId,
        pipelineVerdict.deliveredTo,
        isSpamVerdict(pipelineVerdict.verdict),
        pipelineVerdict.actionStatus === "rescued",
      );
    }

    await this.repository.recordSprayHit({
      fingerprint: pipelineVerdict.sprayFingerprint,
      accountId: pipelineVerdict.accountId,
      deliveredTo:
        pipelineVerdict.deliveredTo ??
        email.toAddresses[0] ??
        fallbackEmailAddress,
      fromAddress: pipelineVerdict.fromAddress,
      subject: pipelineVerdict.subject,
      seenAt: this.now(),
    });

    return saved;
  }

  async processEvent(event: MailboxEvent): Promise<ProcessEventResult> {
    if (event.type === "message.arrived") {
      return this.handleMessageArrived(event);
    }
    if (event.type === "message.moved") {
      return handleMessageMovedEvent(event, {
        repository: this.repository,
        mailbox: this.mailbox,
        now: this.now,
      });
    }
    return { handled: false, reason: `ignored_event_type:${event.type}` };
  }

  private async handleMessageArrived(
    event: MailboxEvent,
  ): Promise<ProcessEventResult> {
    const messageId = event.messageId;
    if (messageId === null || messageId === undefined || messageId === "") {
      return { handled: false, reason: "missing_message_id" };
    }
    const message = await this.mailbox.getMessage(messageId);
    if (message === null) {
      return { handled: false, reason: "message_not_found" };
    }
    if (message.folderPath.trim().toLowerCase() !== "inbox") {
      return { handled: false, reason: "message_not_in_inbox" };
    }
    const ctx = await this.buildContext(message.accountId);
    if (ctx.accountPolicy.mode === "disabled") {
      return { handled: false, reason: "account_disabled" };
    }
    const flags = await this.getFlags();
    const email = toIncomingEmail(message, event.eventSeq);
    const pipelineVerdict = await classifyAndRouteEmail(
      email,
      flags,
      ctx,
      this.mailbox,
    );
    const saved = await this.persistVerdictAndSignals(
      pipelineVerdict,
      email,
      ctx.accountPolicy.emailAddress,
    );
    return { handled: true, kind: "verdict", verdict: saved };
  }

  async reconcile(limit?: number): Promise<ReconcileResult> {
    try {
      await this.syncAccounts();
    } catch (error: unknown) {
      logger.warn("antispam_reconcile_account_sync_failed", { error });
    }
    let lastEventSeq = await this.repository.getCursor(this.consumerId);
    const events = await this.mailbox.listEventsSince(lastEventSeq, limit);

    let processed = 0;
    let verdictsCreated = 0;
    let feedbackRecorded = 0;

    for (const event of events) {
      const result = await this.processEvent(event);
      if (result.handled) {
        if (result.kind === "verdict") {
          verdictsCreated += 1;
        } else {
          feedbackRecorded += 1;
        }
      }
      if (event.eventSeq > lastEventSeq) {
        lastEventSeq = event.eventSeq;
      }
      await this.repository.setCursor(this.consumerId, lastEventSeq);
      processed += 1;
    }

    return { processed, lastEventSeq, verdictsCreated, feedbackRecorded };
  }

  async undoVerdict(verdictId: string): Promise<VerdictRecord> {
    return undoVerdictAction(verdictId, {
      repository: this.repository,
      mailbox: this.mailbox,
      now: this.now,
    });
  }

  async rescueAndAllow(
    verdictId: string,
    allowScope: "sender" | "domain",
  ): Promise<RescueAndAllowResult> {
    const verdict = await this.undoVerdict(verdictId);
    const matchValue =
      allowScope === "sender"
        ? extractEmailAddress(verdict.fromAddress)
        : extractDomain(verdict.fromAddress);
    if (matchValue === null) {
      throw new Error(
        `Could not extract ${allowScope} from address: ${verdict.fromAddress}`,
      );
    }
    const rule = await this.repository.upsertRule({
      kind: "allowlist",
      scopeAccountId: null,
      matchField: allowScope === "sender" ? "from_address" : "from_domain",
      matchValue,
      action: "keep",
      enabled: true,
    });
    return { verdict, rule };
  }

  async runMaintenance(): Promise<MaintenanceResult> {
    const cutoff = new Date(
      this.now().getTime() - this.excerptRetentionDays * 86_400_000,
    );
    return {
      prunedExcerpts: await this.repository.pruneOldExcerpts(cutoff),
      cutoff: cutoff.toISOString(),
    };
  }

  async runShadowBackfill(
    accountId?: string,
    limit = 50,
  ): Promise<BackfillResult> {
    const messages = await this.mailbox.listMessages({
      ...(accountId === undefined ? {} : { accountId }),
      folderPath: "INBOX",
      limit,
    });
    const shadowFlags: PipelineRuntimeFlags = {
      ...(await this.getFlags()),
      mode: "shadow",
    };
    let classified = 0;
    let skipped = 0;
    for (const message of messages) {
      if ((await this.repository.getVerdictByMessageId(message.id)) !== null) {
        skipped += 1;
        continue;
      }
      const ctx = await this.buildContext(message.accountId);
      if (ctx.accountPolicy.mode === "disabled") {
        skipped += 1;
        continue;
      }
      const email = toIncomingEmail(message);
      const pv = await classifyAndRouteEmail(
        email,
        shadowFlags,
        ctx,
        this.mailbox,
      );
      await this.persistVerdictAndSignals(
        pv,
        email,
        ctx.accountPolicy.emailAddress,
      );
      classified += 1;
    }
    return { scanned: messages.length, classified, skipped };
  }

  syncAccounts = () =>
    syncMailboxAccountsToPolicies(this.mailbox, this.repository);
  markNativeSpam = (verdictId: string) =>
    markVerdictAsNativeSpamAction(verdictId, {
      repository: this.repository,
      mailbox: this.mailbox,
    });
  labelVerdict = (input: LabelVerdictInput) =>
    labelVerdictAction(input, {
      repository: this.repository,
      mailbox: this.mailbox,
      undoVerdict: (id) => this.undoVerdict(id),
    });
}
