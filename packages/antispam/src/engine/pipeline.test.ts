import { describe, expect, test, vi } from "vitest";
import { classifyAndRouteEmail, classifyFeedbackFromMove } from "./pipeline.ts";
import {
  DEFAULT_TIER1_MODEL,
  DEFAULT_TIER2_MODEL,
} from "./stage2-classifier.ts";
import type {
  IncomingEmail,
  MailboxActionPort,
  ModelClassifyFn,
  PipelineContext,
  PipelineRuntimeFlags,
  SpamVerdict,
} from "./types.ts";

function makeEmail(overrides: Partial<IncomingEmail> = {}): IncomingEmail {
  return {
    id: "msg-pipe-1",
    accountId: "acc-1",
    folderPath: "INBOX",
    subject: "Quick question about scaling your AI infra",
    fromAddress: "sdr@coldpitch.example",
    toAddresses: ["contact@sjer.red"],
    receivedAt: "2026-01-01T00:00:00Z",
    deliveredTo: "contact@sjer.red",
    excerptText: "Noticed your GitHub repo! Would love to grab 15 minutes.",
    eventSeq: 42n,
    ...overrides,
  };
}

function makeFlags(
  overrides: Partial<PipelineRuntimeFlags> = {},
): PipelineRuntimeFlags {
  return {
    mode: "active",
    tier1Model: DEFAULT_TIER1_MODEL,
    tier2Model: DEFAULT_TIER2_MODEL,
    confidenceThreshold: 0.85,
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<PipelineContext> = {},
): PipelineContext {
  return {
    accountPolicy: {
      accountId: "acc-1",
      emailAddress: "main@sjer.red",
      provider: "imap",
      mode: "active",
      targetFolder: "Suspected Spam",
      useNativeSpamFolder: false,
      recruitingPolicy: "keep_inbox",
      referralPolicy: "keep_inbox",
      filterMarketing: false,
    },
    rules: [],
    isRescued: () => false,
    isSentRecipient: () => false,
    isRepliedThread: () => false,
    getSprayHits: () => [],
    getRecentFeedback: () => [],
    ...overrides,
  };
}

function makeActions(): {
  readonly port: MailboxActionPort;
  readonly moveMessage: ReturnType<
    typeof vi.fn<MailboxActionPort["moveMessage"]>
  >;
} {
  const moveMessage = vi.fn<MailboxActionPort["moveMessage"]>(async () => ({
    actionId: "action-123",
  }));
  return { port: { moveMessage }, moveMessage };
}

function makeModel(verdict: SpamVerdict): ModelClassifyFn {
  return async () => verdict;
}

describe("classifyAndRouteEmail", () => {
  test("Stage 0 bypass short-circuits LLM and keeps message", async () => {
    const { port, moveMessage } = makeActions();
    const classifyWithModel = vi.fn<ModelClassifyFn>();

    const result = await classifyAndRouteEmail(
      makeEmail({
        fromAddress: "notifications@github.com",
        authenticationResults:
          "mx.example; dkim=pass header.d=github.com; dmarc=pass",
      }),
      makeFlags(),
      makeContext({ classifyWithModel }),
      port,
    );

    expect(result.stage).toBe("stage0_bypass");
    expect(result.verdict).toBe("ham");
    expect(result.actionStatus).toBe("kept");
    expect(classifyWithModel).not.toHaveBeenCalled();
    expect(moveMessage).not.toHaveBeenCalled();
  });

  test("shadow mode records shadow_would_move and NEVER calls moveMessage", async () => {
    const { port, moveMessage } = makeActions();
    const result = await classifyAndRouteEmail(
      makeEmail(),
      makeFlags({ mode: "shadow" }),
      makeContext({
        classifyWithModel: makeModel({
          verdict: "llm_cold_outreach",
          confidence: 0.96,
          category: "saas_cold_pitch",
          reason: "Unsolicited personalized SaaS outreach",
          pitchIndicators: ["15 minutes", "scaling your AI infra"],
          isSolicited: false,
          senderIntent: "Book sales call",
        }),
      }),
      port,
    );

    expect(result.actionStatus).toBe("shadow_would_move");
    expect(result.targetFolder).toBe("Suspected Spam");
    expect(result.mailboxActionId).toBeNull();
    expect(moveMessage).not.toHaveBeenCalled();
  });

  test("active mode moves high-confidence llm_cold_outreach with deterministic idempotency key", async () => {
    const { port, moveMessage } = makeActions();
    const result = await classifyAndRouteEmail(
      makeEmail({ id: "msg-999" }),
      makeFlags({ mode: "active" }),
      makeContext({
        classifyWithModel: makeModel({
          verdict: "llm_cold_outreach",
          confidence: 0.95,
          category: "saas_cold_pitch",
          reason: "Unsolicited SaaS pitch",
          pitchIndicators: ["grab 15 minutes"],
          isSolicited: false,
          senderIntent: "Book demo",
        }),
      }),
      port,
    );

    expect(result.actionStatus).toBe("moved");
    expect(result.targetFolder).toBe("Suspected Spam");
    expect(result.mailboxActionId).toBe("action-123");
    expect(moveMessage).toHaveBeenCalledWith({
      idempotencyKey: "antispam:v1:msg-999",
      accountId: "acc-1",
      messageId: "msg-999",
      targetFolder: "Suspected Spam",
      reason: "Unsolicited SaaS pitch",
    });
  });

  test("NEVER moves ham, uncertain, or low-confidence spam", async () => {
    const { port, moveMessage } = makeActions();

    const uncertain = await classifyAndRouteEmail(
      makeEmail(),
      makeFlags({ mode: "active", confidenceThreshold: 0.85 }),
      makeContext({
        classifyWithModel: makeModel({
          verdict: "uncertain",
          confidence: 0.99,
          category: "ambiguous",
          reason: "Insufficient evidence",
          pitchIndicators: [],
          isSolicited: false,
          senderIntent: "Unclear",
        }),
      }),
      port,
    );
    expect(uncertain.actionStatus).toBe("kept");

    const lowConf = await classifyAndRouteEmail(
      makeEmail(),
      makeFlags({ mode: "active", confidenceThreshold: 0.85 }),
      makeContext({
        classifyWithModel: makeModel({
          verdict: "llm_cold_outreach",
          confidence: 0.72,
          category: "possible_pitch",
          reason: "Borderline",
          pitchIndicators: [],
          isSolicited: false,
          senderIntent: "Unclear",
        }),
      }),
      port,
    );
    expect(lowConf.actionStatus).toBe("kept");
    expect(moveMessage).not.toHaveBeenCalled();
  });

  test("respects recruitingPolicy, referralPolicy, and filterMarketing", async () => {
    const { port, moveMessage } = makeActions();
    const recruitingModel = makeModel({
      verdict: "human_recruiting",
      confidence: 0.95,
      category: "engineering_role",
      reason: "Genuine staff engineer recruiting pitch",
      pitchIndicators: [],
      isSolicited: false,
      senderIntent: "Recruit for engineering role",
    });

    const keptRecruiting = await classifyAndRouteEmail(
      makeEmail(),
      makeFlags({ mode: "active" }),
      makeContext({ classifyWithModel: recruitingModel }),
      port,
    );
    expect(keptRecruiting.actionStatus).toBe("kept");
    expect(moveMessage).not.toHaveBeenCalled();

    const movedRecruiting = await classifyAndRouteEmail(
      makeEmail(),
      makeFlags({ mode: "active" }),
      makeContext({
        classifyWithModel: recruitingModel,
        accountPolicy: {
          accountId: "acc-1",
          emailAddress: "main@sjer.red",
          provider: "imap",
          mode: "active",
          targetFolder: "Suspected Spam",
          useNativeSpamFolder: false,
          recruitingPolicy: "separate_folder",
          referralPolicy: "keep_inbox",
          filterMarketing: false,
        },
      }),
      port,
    );
    expect(movedRecruiting.actionStatus).toBe("moved");
    expect(movedRecruiting.targetFolder).toBe("Recruiting");
  });
});

describe("classifyFeedbackFromMove", () => {
  test("detects false positives, false negatives, and unrelated moves", () => {
    expect(
      classifyFeedbackFromMove({
        fromFolderPath: "Suspected Spam",
        toFolderPath: "INBOX",
      }),
    ).toBe("false_positive");

    expect(
      classifyFeedbackFromMove({
        fromFolderPath: "Junk",
        toFolderPath: "Inbox",
      }),
    ).toBe("false_positive");

    expect(
      classifyFeedbackFromMove({
        fromFolderPath: "INBOX",
        toFolderPath: "Suspected Spam",
      }),
    ).toBe("false_negative");

    expect(
      classifyFeedbackFromMove({
        fromFolderPath: "INBOX",
        toFolderPath: "Custom Quarantine",
        targetSpamFolder: "Custom Quarantine",
      }),
    ).toBe("false_negative");

    expect(
      classifyFeedbackFromMove({
        fromFolderPath: "INBOX",
        toFolderPath: "Archive",
      }),
    ).toBeNull();
  });
});
