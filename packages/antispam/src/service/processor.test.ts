import { expect, test } from "vitest";
import type {
  ModelClassifyFn,
  MoveMessageInput,
  PipelineRuntimeFlags,
} from "@shepherdjerred/antispam/engine/types.ts";
import type {
  MailboxClientPort,
  MailboxEvent,
  MailboxMessage,
} from "@shepherdjerred/antispam/mailbox/client.ts";
import { InMemoryAntispamRepository } from "@shepherdjerred/antispam/store/memory-repository.ts";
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
              params?.accountId === undefined ||
              m.accountId === params.accountId,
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

test("reconcile processes message.arrived, moves in active mode, updates cursor & stats", async () => {
  const repo = new InMemoryAntispamRepository();
  await repo.upsertAccountPolicy({
    accountId: "acct-1",
    emailAddress: "jerred@sjer.red",
    provider: "fastmail",
    mode: "active",
    targetFolder: "Suspected Spam",
  });

  const moves: MoveMessageInput[] = [];
  const mailbox = createFakeMailbox({
    moves,
    messages: [
      {
        id: "msg-1",
        accountId: "acct-1",
        folderPath: "INBOX",
        subject: "Quick 15-minute chat about your stack",
        fromAddress: "Alex <alex@growthagency.io>",
        toAddresses: ["contact@sjer.red"],
        deliveredTo: "contact@sjer.red",
        receivedAt: "2026-02-01T00:00:00.000Z",
        excerptText: "Saw your GitHub, let's hop on a quick 15-minute call.",
        eventSeq: 10n,
      },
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

  const processor = new AntispamProcessor({
    repository: repo,
    mailbox,
    getFlags: () => Promise.resolve(DEFAULT_FLAGS),
    classifyWithModel: SPAM_CLASSIFIER,
  });

  const result = await processor.reconcile();
  expect(result).toEqual({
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

  const verdict = await repo.getVerdictByMessageId("msg-1");
  expect(verdict?.actionStatus).toBe("moved");
  expect(verdict?.verdict).toBe("llm_cold_outreach");

  const aliases = await repo.listAliasStats();
  expect(aliases[0]).toMatchObject({
    deliveredTo: "contact@sjer.red",
    totalCount: 1,
    spamCount: 1,
  });
});

test("handles message.moved rescue feedback and marks rescued", async () => {
  const repo = new InMemoryAntispamRepository();
  await repo.upsertAccountPolicy({
    accountId: "acct-1",
    emailAddress: "jerred@sjer.red",
    provider: "fastmail",
    mode: "active",
  });

  const saved = await repo.saveVerdict({
    accountId: "acct-1",
    mailboxMessageId: "msg-2",
    mailboxEventSeq: 20n,
    stage: "stage2_tier2",
    tierUsed: "tier2",
    verdict: "llm_cold_outreach",
    confidence: 0.93,
    category: "cold_sales",
    reason: "Suspected pitch",
    modelId: "gpt-6.1-terra",
    actionStatus: "moved",
    targetFolder: "Suspected Spam",
    mailboxActionId: "act-1",
    aliasClass: "public_contact",
    deliveredTo: "contact@sjer.red",
    fromAddress: "real@human.org",
    subject: "Bug report",
    excerptText: "Found a bug",
    pitchIndicators: [],
    obfuscationFlags: [],
    authSummary: "spf=pass",
  });

  const mailbox = createFakeMailbox({});
  const processor = new AntispamProcessor({
    repository: repo,
    mailbox,
    getFlags: () => Promise.resolve(DEFAULT_FLAGS),
  });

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
  const updatedVerdict = await repo.getVerdict(saved.id);
  expect(updatedVerdict?.actionStatus).toBe("rescued");
  const feedback = await repo.listRecentFeedback(5, "acct-1");
  expect(feedback[0]?.kind).toBe("false_positive");
});

test("rescueAndAllow moves message back to INBOX with idempotency key and adds allowlist rule", async () => {
  const repo = new InMemoryAntispamRepository();
  const saved = await repo.saveVerdict({
    accountId: "acct-1",
    mailboxMessageId: "msg-3",
    mailboxEventSeq: 30n,
    stage: "stage2_tier2",
    tierUsed: "tier2",
    verdict: "llm_cold_outreach",
    confidence: 0.9,
    category: "cold_sales",
    reason: "Pitch",
    modelId: "gpt-6.1-terra",
    actionStatus: "moved",
    targetFolder: "Suspected Spam",
    mailboxActionId: "act-old",
    aliasClass: "public_contact",
    deliveredTo: "contact@sjer.red",
    fromAddress: "Alice <alice@goodco.dev>",
    subject: "Hello",
    excerptText: "Hi",
    pitchIndicators: [],
    obfuscationFlags: [],
    authSummary: "spf=pass",
  });

  const moves: MoveMessageInput[] = [];
  const mailbox = createFakeMailbox({ moves });
  const processor = new AntispamProcessor({
    repository: repo,
    mailbox,
    getFlags: () => Promise.resolve(DEFAULT_FLAGS),
  });

  const { verdict, rule } = await processor.rescueAndAllow(saved.id, "domain");

  expect(moves).toHaveLength(1);
  expect(moves[0]).toMatchObject({
    idempotencyKey: `antispam:undo:${saved.id}`,
    targetFolder: "INBOX",
    messageId: "msg-3",
  });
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
  const repo = new InMemoryAntispamRepository();
  await repo.upsertAccountPolicy({
    accountId: "acct-1",
    emailAddress: "jerred@sjer.red",
    provider: "fastmail",
    mode: "active",
  });

  const moves: MoveMessageInput[] = [];
  const mailbox = createFakeMailbox({
    moves,
    messages: [
      {
        id: "msg-bf-1",
        accountId: "acct-1",
        folderPath: "INBOX",
        subject: "Cold pitch",
        fromAddress: "rep@saas.io",
        toAddresses: ["contact@sjer.red"],
        deliveredTo: "contact@sjer.red",
        receivedAt: "2026-02-01T00:00:00.000Z",
        excerptText: "Book a demo",
        eventSeq: 1n,
      },
    ],
  });

  const processor = new AntispamProcessor({
    repository: repo,
    mailbox,
    getFlags: () => Promise.resolve(DEFAULT_FLAGS),
    classifyWithModel: SPAM_CLASSIFIER,
  });

  const first = await processor.runShadowBackfill("acct-1", 10);
  expect(first).toEqual({ scanned: 1, classified: 1, skipped: 0 });
  expect(moves).toHaveLength(0);
  const backfilled = await repo.getVerdictByMessageId("msg-bf-1");
  expect(backfilled?.actionStatus).toBe("shadow_would_move");

  const second = await processor.runShadowBackfill("acct-1", 10);
  expect(second).toEqual({ scanned: 1, classified: 0, skipped: 1 });
});
