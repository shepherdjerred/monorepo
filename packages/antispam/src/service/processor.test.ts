import { expect, test } from "vitest";
import type {
  ModelClassifyFn,
  MoveMessageInput,
  PipelineRuntimeFlags,
} from "@shepherdjerred/antispam/engine/types.ts";
import type { MailboxClientPort } from "@shepherdjerred/antispam/mailbox/client.ts";
import type {
  MailboxEvent,
  MailboxMessage,
} from "@shepherdjerred/antispam/mailbox/schemas.ts";
import { InMemoryAntispamRepository } from "@shepherdjerred/antispam/store/memory-repository.ts";
import type { SaveVerdictInput } from "@shepherdjerred/antispam/store/repository.ts";
import { AntispamProcessor } from "./processor.ts";

function createFakeMailbox(options: {
  readonly messages?: readonly MailboxMessage[];
  readonly events?: readonly MailboxEvent[];
  readonly moves?: MoveMessageInput[];
}): MailboxClientPort {
  const messagesById = new Map(
    (options.messages ?? []).map((msg) => [msg.id, msg]),
  );
  const events = options.events ?? [];
  const moves = options.moves ?? [];

  return {
    listAccounts: () => Promise.resolve([]),
    listEventsSince: (since) =>
      Promise.resolve(events.filter((e) => e.eventSeq > since)),
    getMessage: (id) => Promise.resolve(messagesById.get(id) ?? null),
    listMessages: (params) =>
      Promise.resolve(
        [...messagesById.values()]
          .filter(
            (m) =>
              (params?.accountId === undefined ||
                m.accountId === params.accountId) &&
              (params?.folderPath === undefined ||
                m.folderPath === params.folderPath),
          )
          .slice(0, params?.limit ?? 50),
      ),
    moveMessage: (input) => {
      moves.push(input);
      return Promise.resolve({ actionId: `act-${String(moves.length)}` });
    },
    streamEvents: () => Promise.resolve(),
  };
}

const DEFAULT_FLAGS: PipelineRuntimeFlags = {
  mode: "active",
  tier1Model: "gpt-6-luna",
  tier2Model: "gpt-6.1-terra",
  confidenceThreshold: 0.85,
};

const SPAM_CLASSIFIER: ModelClassifyFn = () =>
  Promise.resolve({
    verdict: "llm_cold_outreach",
    confidence: 0.95,
    category: "cold_sales",
    reason: "Unsolicited personalized SaaS outreach",
    pitchIndicators: ["quick 15-minute chat"],
    isSolicited: false,
    senderIntent: "sales_pitch",
  });

async function createActiveRepo(): Promise<InMemoryAntispamRepository> {
  const repo = new InMemoryAntispamRepository();
  await repo.upsertAccountPolicy({
    accountId: "acct-1",
    emailAddress: "jerred@sjer.red",
    provider: "fastmail",
    mode: "active",
    targetFolder: "Suspected Spam",
  });
  return repo;
}

function makeVerdictInput(
  overrides: Partial<SaveVerdictInput> & { readonly mailboxMessageId: string },
): SaveVerdictInput {
  return {
    accountId: "acct-1",
    mailboxEventSeq: 20n,
    stage: "stage2_tier2",
    tierUsed: "tier2",
    verdict: "llm_cold_outreach",
    confidence: 0.92,
    category: "cold_sales",
    reason: "Pitch",
    modelId: "gpt-6.1-terra",
    actionStatus: "moved",
    targetFolder: "Suspected Spam",
    mailboxActionId: "act-1",
    aliasClass: "public_contact",
    deliveredTo: "contact@sjer.red",
    fromAddress: "rep@saas.io",
    subject: "Quick chat",
    excerptText: "Demo?",
    pitchIndicators: [],
    obfuscationFlags: [],
    authSummary: "spf=pass",
    ...overrides,
  };
}

function makeMessage(
  overrides: Partial<MailboxMessage> & { readonly id: string },
): MailboxMessage {
  return {
    accountId: "acct-1",
    folderPath: "INBOX",
    subject: "Cold pitch",
    fromAddress: "rep@saas.io",
    toAddresses: ["contact@sjer.red"],
    deliveredTo: "contact@sjer.red",
    receivedAt: "2026-02-01T00:00:00.000Z",
    excerptText: "Book a demo",
    eventSeq: 1n,
    ...overrides,
  };
}

async function setupProcessor(options: {
  readonly messages?: readonly MailboxMessage[];
  readonly events?: readonly MailboxEvent[];
  readonly withClassifier?: boolean;
}) {
  const repo = await createActiveRepo();
  const moves: MoveMessageInput[] = [];
  const processor = new AntispamProcessor({
    repository: repo,
    mailbox: createFakeMailbox({
      moves,
      ...(options.messages === undefined ? {} : { messages: options.messages }),
      ...(options.events === undefined ? {} : { events: options.events }),
    }),
    getFlags: () => Promise.resolve(DEFAULT_FLAGS),
    ...(options.withClassifier === true
      ? { classifyWithModel: SPAM_CLASSIFIER }
      : {}),
  });
  return { repo, moves, processor };
}

test("reconcile processes message.arrived, moves in active mode, updates cursor & stats", async () => {
  const { repo, moves, processor } = await setupProcessor({
    withClassifier: true,
    messages: [
      makeMessage({
        id: "msg-1",
        subject: "Quick 15-minute chat about your stack",
        fromAddress: "Alex <alex@growthagency.io>",
        excerptText: "Saw your GitHub, let's hop on a quick 15-minute call.",
        eventSeq: 10n,
      }),
    ],
    events: [
      {
        eventSeq: 10n,
        type: "message.arrived",
        accountId: "acct-1",
        messageId: "msg-1",
      },
    ],
  });

  expect(await processor.reconcile()).toEqual({
    processed: 1,
    lastEventSeq: 10n,
    verdictsCreated: 1,
    feedbackRecorded: 0,
  });
  expect(await repo.getCursor()).toBe(10n);
  expect(moves).toHaveLength(1);
  expect(moves[0]).toMatchObject({
    idempotencyKey: "antispam:v1:msg-1",
    targetFolder: "Suspected Spam",
  });
  expect(await repo.getVerdictByMessageId("msg-1")).toMatchObject({
    actionStatus: "moved",
    verdict: "llm_cold_outreach",
  });
  const aliases = await repo.listAliasStats();
  expect(aliases[0]).toMatchObject({
    deliveredTo: "contact@sjer.red",
    totalCount: 1,
    spamCount: 1,
  });
});

test("handles message.moved rescue feedback and marks rescued", async () => {
  const { repo, processor } = await setupProcessor({});
  const saved = await repo.saveVerdict(
    makeVerdictInput({
      mailboxMessageId: "msg-2",
      fromAddress: "real@human.org",
      subject: "Bug report",
      excerptText: "Found a bug",
    }),
  );

  const moveResult = await processor.processEvent({
    eventSeq: 21n,
    type: "message.moved",
    accountId: "acct-1",
    messageId: "msg-2",
    fromFolderPath: "Suspected Spam",
    toFolderPath: "INBOX",
  });

  expect(moveResult).toEqual({
    handled: true,
    kind: "feedback",
    feedbackKind: "false_positive",
  });
  expect(await repo.isRescued("msg-2")).toBe(true);
  const updated = await repo.getVerdict(saved.id);
  expect(updated?.actionStatus).toBe("rescued");
  const feedback = await repo.listRecentFeedback(5, "acct-1");
  expect(feedback[0]?.kind).toBe("false_positive");
});

test("rescueAndAllow moves message back to INBOX with idempotency key and adds allowlist rule", async () => {
  const { repo, moves, processor } = await setupProcessor({});
  const saved = await repo.saveVerdict(
    makeVerdictInput({
      mailboxMessageId: "msg-3",
      mailboxEventSeq: 30n,
      mailboxActionId: "act-old",
      fromAddress: "Alice <alice@goodco.dev>",
    }),
  );

  const { verdict, rule } = await processor.rescueAndAllow(saved.id, "domain");
  expect(moves).toEqual([
    expect.objectContaining({
      idempotencyKey: `antispam:undo:${saved.id}`,
      targetFolder: "INBOX",
      messageId: "msg-3",
    }),
  ]);
  expect(verdict.actionStatus).toBe("undone");
  expect(await repo.isRescued("msg-3")).toBe(true);
  expect(rule).toMatchObject({
    kind: "allowlist",
    matchField: "from_domain",
    matchValue: "goodco.dev",
    action: "keep",
    enabled: true,
  });
});

test("runShadowBackfill forces shadow mode and never moves mail", async () => {
  const { repo, moves, processor } = await setupProcessor({
    withClassifier: true,
    messages: [makeMessage({ id: "msg-bf-1" })],
  });

  expect(await processor.runShadowBackfill("acct-1", 10)).toEqual({
    scanned: 1,
    classified: 1,
    skipped: 0,
  });
  expect(moves).toHaveLength(0);
  const backfilled = await repo.getVerdictByMessageId("msg-bf-1");
  expect(backfilled?.actionStatus).toBe("shadow_would_move");
  expect(await processor.runShadowBackfill("acct-1", 10)).toEqual({
    scanned: 1,
    classified: 0,
    skipped: 1,
  });
});

test("default AntispamProcessor bypasses Sent recipients at stage0_bypass", async () => {
  const { moves, processor } = await setupProcessor({
    withClassifier: true,
    messages: [
      makeMessage({
        id: "msg-sent-1",
        folderPath: "Sent",
        subject: "Checking in",
        fromAddress: "jerred@sjer.red",
        toAddresses: ["Friend <friend@example.org>"],
      }),
      makeMessage({
        id: "msg-reply-1",
        folderPath: "INBOX",
        subject: "Re: Checking in",
        fromAddress: "Friend <friend@example.org>",
        toAddresses: ["jerred@sjer.red"],
        deliveredTo: "jerred@sjer.red",
        eventSeq: 2n,
      }),
    ],
  });

  const result = await processor.processEvent({
    eventSeq: 2n,
    type: "message.arrived",
    accountId: "acct-1",
    messageId: "msg-reply-1",
  });
  expect(result.handled).toBe(true);
  if (result.handled && result.kind === "verdict") {
    expect(result.verdict.stage).toBe("stage0_bypass");
    expect(result.verdict.category).toBe("sent_or_thread");
    expect(result.verdict.actionStatus).toBe("kept");
  }
  expect(moves).toHaveLength(0);
});

test("skips message.arrived when message is no longer in INBOX", async () => {
  const { repo, moves, processor } = await setupProcessor({
    withClassifier: true,
    messages: [
      makeMessage({
        id: "msg-archived-1",
        folderPath: "Archive",
        eventSeq: 40n,
      }),
    ],
    events: [
      {
        eventSeq: 40n,
        type: "message.arrived",
        accountId: "acct-1",
        messageId: "msg-archived-1",
      },
    ],
  });

  expect(await processor.reconcile()).toEqual({
    processed: 1,
    lastEventSeq: 40n,
    verdictsCreated: 0,
    feedbackRecorded: 0,
  });
  expect(await repo.getVerdictByMessageId("msg-archived-1")).toBeNull();
  expect(moves).toHaveLength(0);
});

test("excludes classifier-generated moves from false_negative but records manual INBOX->Spam drags", async () => {
  const { repo, processor } = await setupProcessor({});
  await repo.saveVerdict(
    makeVerdictInput({
      mailboxMessageId: "msg-auto-moved",
      mailboxEventSeq: 50n,
      actionStatus: "moved",
      mailboxActionId: "act-auto-1",
    }),
  );
  await repo.saveVerdict(
    makeVerdictInput({
      mailboxMessageId: "msg-manual-fn",
      mailboxEventSeq: 51n,
      verdict: "ham",
      actionStatus: "kept",
      targetFolder: null,
      mailboxActionId: null,
    }),
  );

  expect(
    await processor.processEvent({
      eventSeq: 52n,
      type: "message.moved",
      accountId: "acct-1",
      messageId: "msg-auto-moved",
      fromFolderPath: "INBOX",
      toFolderPath: "Suspected Spam",
    }),
  ).toEqual({ handled: false, reason: "classifier_generated_move" });
  expect(await repo.listRecentFeedback(10, "acct-1")).toHaveLength(0);

  expect(
    await processor.processEvent({
      eventSeq: 53n,
      type: "message.moved",
      accountId: "acct-1",
      messageId: "msg-manual-fn",
      fromFolderPath: "INBOX",
      toFolderPath: "Spam",
    }),
  ).toEqual({
    handled: true,
    kind: "feedback",
    feedbackKind: "false_negative",
  });
  const feedback = await repo.listRecentFeedback(10, "acct-1");
  expect(feedback).toHaveLength(1);
  expect(feedback[0]).toMatchObject({
    mailboxMessageId: "msg-manual-fn",
    kind: "false_negative",
  });
});
