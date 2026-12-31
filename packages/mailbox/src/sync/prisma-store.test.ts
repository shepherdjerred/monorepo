import type {
  MailboxAccount as PrismaMailboxAccount,
  MailboxActionLog as PrismaMailboxActionLog,
  MailboxEvent as PrismaMailboxEvent,
  MailboxFolder as PrismaMailboxFolder,
  MailboxMessage as PrismaMailboxMessage,
  Prisma,
} from "#generated/prisma/client.ts";
import type { NormalizedEmailMessage } from "@shepherdjerred/mailbox/transport/types.ts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { PrismaMailboxStore } from "./prisma-store.ts";
import type {
  MailboxMessageWithFolder,
  MailboxPrismaClient,
  MailboxPrismaTx,
} from "./prisma-store-types.ts";

function toJsonValue(value: Prisma.InputJsonValue): Prisma.JsonValue {
  return z.json().parse(structuredClone(value));
}

type FakeState = {
  readonly accounts: Map<string, PrismaMailboxAccount>;
  readonly folders: Map<string, PrismaMailboxFolder>;
  readonly messages: Map<string, PrismaMailboxMessage>;
  readonly events: PrismaMailboxEvent[];
  readonly actionLogs: Map<string, PrismaMailboxActionLog>;
  nextSeq: bigint;
  disconnected: boolean;
  transactionCount: number;
  simulateActionLogRaceOnce: boolean;
};

function createMessageDelegate(
  state: FakeState,
  withFolder: (msg: PrismaMailboxMessage) => MailboxMessageWithFolder,
): MailboxPrismaTx["mailboxMessage"] {
  return {
    findUnique: ({ where }) => {
      if ("id" in where) {
        const found = state.messages.get(where.id);
        return Promise.resolve(found === undefined ? null : withFolder(found));
      }
      const { accountId, stableKey } = where.accountId_stableKey;
      for (const msg of state.messages.values()) {
        if (msg.accountId === accountId && msg.stableKey === stableKey) {
          return Promise.resolve(withFolder(msg));
        }
      }
      return Promise.resolve(null);
    },
    findMany: ({ where, orderBy, take }) => {
      let rows = [...state.messages.values()].map((m) => withFolder(m));
      if (where.accountId !== undefined) {
        rows = rows.filter((m) => m.accountId === where.accountId);
      }
      if (where.folder?.folderPath !== undefined) {
        rows = rows.filter(
          (m) => m.folder.folderPath === where.folder?.folderPath,
        );
      }
      rows.sort((a, b) =>
        orderBy.eventSeq === "desc"
          ? Number(b.eventSeq - a.eventSeq)
          : Number(a.eventSeq - b.eventSeq),
      );
      if (take !== undefined) {
        rows = rows.slice(0, take);
      }
      return Promise.resolve(rows);
    },
    create: ({ data }) => {
      const now = new Date();
      const created: PrismaMailboxMessage = {
        id: crypto.randomUUID(),
        accountId: data.accountId,
        stableKey: data.stableKey,
        folderId: data.folderId,
        currentUid: data.currentUid,
        providerMessageId: data.providerMessageId ?? null,
        s3RawKey: data.s3RawKey,
        subject: data.subject,
        fromAddress: data.fromAddress,
        toAddresses: toJsonValue(data.toAddresses),
        receivedAt: data.receivedAt,
        excerptText: data.excerptText,
        rawBody: data.rawBody,
        replyTo: data.replyTo,
        returnPath: data.returnPath,
        deliveredTo: data.deliveredTo,
        inReplyTo: data.inReplyTo,
        referencesHeader: data.referencesHeader,
        authenticationResults: data.authenticationResults,
        listUnsubscribe: data.listUnsubscribe,
        listId: data.listId,
        xSpamHeadersJson: toJsonValue(data.xSpamHeadersJson),
        contentSha256: data.contentSha256,
        eventSeq: data.eventSeq,
        createdAt: now,
        updatedAt: now,
      };
      state.messages.set(created.id, created);
      return Promise.resolve(withFolder(created));
    },
    update: ({ where, data }) => {
      const existing = state.messages.get(where.id);
      if (existing === undefined) {
        return Promise.reject(new Error(`Message ${where.id} not found`));
      }
      const updated: PrismaMailboxMessage = {
        ...existing,
        folderId: data.folderId ?? existing.folderId,
        currentUid: data.currentUid ?? existing.currentUid,
        providerMessageId:
          data.providerMessageId === undefined
            ? existing.providerMessageId
            : data.providerMessageId,
        eventSeq: data.eventSeq ?? existing.eventSeq,
        updatedAt: new Date(),
      };
      state.messages.set(updated.id, updated);
      return Promise.resolve(withFolder(updated));
    },
  };
}

function createFakeMailboxPrisma(): {
  readonly prisma: MailboxPrismaClient;
  readonly seedAccount: (account: PrismaMailboxAccount) => void;
  readonly state: FakeState;
} {
  const state: FakeState = {
    accounts: new Map(),
    folders: new Map(),
    messages: new Map(),
    events: [],
    actionLogs: new Map(),
    nextSeq: 1n,
    disconnected: false,
    transactionCount: 0,
    simulateActionLogRaceOnce: false,
  };

  const withFolder = (msg: PrismaMailboxMessage): MailboxMessageWithFolder => ({
    ...msg,
    folder: { folderPath: state.folders.get(msg.folderId)?.folderPath ?? "" },
  });

  const tx: MailboxPrismaTx = {
    mailboxAccount: {
      findMany: () => Promise.resolve([...state.accounts.values()]),
      findUnique: ({ where }) =>
        Promise.resolve(state.accounts.get(where.id) ?? null),
    },
    mailboxFolder: {
      findMany: (args) => {
        const all = [...state.folders.values()];
        const filtered =
          args?.where?.accountId === undefined
            ? all
            : all.filter((f) => f.accountId === args.where?.accountId);
        return Promise.resolve(
          filtered.toSorted((a, b) => a.folderPath.localeCompare(b.folderPath)),
        );
      },
      upsert: ({ where, create }) => {
        for (const folder of state.folders.values()) {
          if (
            folder.accountId === where.accountId_folderPath.accountId &&
            folder.folderPath === where.accountId_folderPath.folderPath
          ) {
            return Promise.resolve(folder);
          }
        }
        const now = new Date();
        const created: PrismaMailboxFolder = {
          id: crypto.randomUUID(),
          accountId: create.accountId,
          folderPath: create.folderPath,
          watchMode: create.watchMode,
          uidValidity: null,
          highestModSeq: null,
          lastSeenUid: 0,
          deltaLink: null,
          createdAt: now,
          updatedAt: now,
        };
        state.folders.set(created.id, created);
        return Promise.resolve(created);
      },
      update: ({ where, data }) => {
        const existing = state.folders.get(where.id);
        if (existing === undefined) {
          return Promise.reject(new Error(`Folder ${where.id} not found`));
        }
        const updated: PrismaMailboxFolder = {
          ...existing,
          uidValidity: data.uidValidity,
          highestModSeq: data.highestModSeq,
          lastSeenUid: data.lastSeenUid,
          deltaLink:
            data.deltaLink === undefined ? existing.deltaLink : data.deltaLink,
          updatedAt: new Date(),
        };
        state.folders.set(updated.id, updated);
        return Promise.resolve(updated);
      },
    },
    mailboxMessage: createMessageDelegate(state, withFolder),
    mailboxEvent: {
      create: ({ data }) => {
        const created: PrismaMailboxEvent = {
          eventSeq: state.nextSeq,
          kind: data.kind,
          accountId: data.accountId,
          messageId: data.messageId,
          fromFolderPath: data.fromFolderPath,
          toFolderPath: data.toFolderPath,
          createdAt: new Date(),
        };
        state.nextSeq += 1n;
        state.events.push(created);
        return Promise.resolve(created);
      },
      findMany: ({ where, take }) =>
        Promise.resolve(
          state.events
            .filter((e) => e.eventSeq > where.eventSeq.gt)
            .slice(0, take),
        ),
    },
    mailboxActionLog: {
      findUnique: ({ where }) =>
        Promise.resolve(state.actionLogs.get(where.idempotencyKey) ?? null),
      create: ({ data }) => {
        if (state.actionLogs.has(data.idempotencyKey)) {
          return Promise.reject(
            Object.assign(new Error("Unique violation"), { code: "P2002" }),
          );
        }
        const created: PrismaMailboxActionLog = {
          id: crypto.randomUUID(),
          idempotencyKey: data.idempotencyKey,
          accountId: data.accountId,
          messageId: data.messageId,
          previousFolder: data.previousFolder,
          targetFolder: data.targetFolder,
          reason: data.reason,
          undoAction: toJsonValue(data.undoAction),
          actorConsumerId: data.actorConsumerId,
          appliedAt: new Date(),
        };
        state.actionLogs.set(data.idempotencyKey, created);
        if (state.simulateActionLogRaceOnce) {
          state.simulateActionLogRaceOnce = false;
          return Promise.reject(
            Object.assign(new Error("Unique violation"), { code: "P2002" }),
          );
        }
        return Promise.resolve(created);
      },
      findMany: ({ where, take }) => {
        let rows = [...state.actionLogs.values()];
        if (where?.accountId !== undefined) {
          rows = rows.filter((r) => r.accountId === where.accountId);
        }
        rows.sort((a, b) => b.appliedAt.getTime() - a.appliedAt.getTime());
        if (take !== undefined) {
          rows = rows.slice(0, take);
        }
        return Promise.resolve(rows);
      },
    },
  };

  const prisma: MailboxPrismaClient = {
    ...tx,
    $transaction: async <T>(fn: (inner: MailboxPrismaTx) => Promise<T>) => {
      state.transactionCount += 1;
      return fn(tx);
    },
    $disconnect: () => {
      state.disconnected = true;
      return Promise.resolve();
    },
  };

  return {
    prisma,
    seedAccount: (account) => {
      state.accounts.set(account.id, account);
    },
    state,
  };
}

function sampleParsedEmail(stableKey: string): NormalizedEmailMessage {
  return {
    stableKey,
    rfcMessageId: `<${stableKey}@amazon.com>`,
    gmailMessageId: null,
    subject: "Order Confirmation #1234",
    fromAddress: "orders@amazon.com",
    toAddresses: ["jerred@example.com", "receipts@example.com"],
    receivedAt: new Date("2026-12-26T15:00:00.000Z"),
    excerptText: "Your order has shipped.",
    replyTo: "noreply@amazon.com",
    returnPath: "bounces@amazon.com",
    deliveredTo: "jerred@example.com",
    inReplyTo: null,
    referencesHeader: null,
    authenticationResults: "spf=pass dkim=pass",
    listUnsubscribe: "<mailto:unsub@amazon.com>",
    listId: "orders.amazon.com",
    xSpamHeaders: {
      "x-spam-score": ["0.1"],
      "x-spam-flag": ["NO"],
    },
    contentSha256: "abc123def456",
    bodyText: "Your order has shipped. Total: $12.00",
  };
}

describe("PrismaMailboxStore", () => {
  it("maps accounts, folders, and bigint sync cursors", async () => {
    const fake = createFakeMailboxPrisma();
    const now = new Date();
    fake.seedAccount({
      id: "acct-1",
      provider: "fastmail",
      emailAddress: "jerred@fastmail.com",
      imapHost: "imap.fastmail.com",
      imapPort: 993,
      authMode: "app_password",
      transportKey: "imap_idle",
      status: "active",
      lastError: null,
      createdAt: now,
      updatedAt: now,
    });

    const store = new PrismaMailboxStore(fake.prisma);
    const accounts = await store.listAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0]?.emailAddress).toBe("jerred@fastmail.com");
    const acct = await store.getAccount("acct-1");
    expect(acct?.provider).toBe("fastmail");
    expect(await store.getAccount("missing")).toBeUndefined();

    const inbox = await store.getOrCreateFolder("acct-1", "INBOX", "idle");
    const inboxAgain = await store.getOrCreateFolder("acct-1", "INBOX", "idle");
    expect(inboxAgain.id).toBe(inbox.id);

    const updated = await store.updateFolderCursor(inbox.id, {
      folderPath: "INBOX",
      uidValidity: 9_007_199_254_740_993n,
      highestModSeq: 42_000n,
      lastSeenUid: 108,
    });
    expect(updated.uidValidity).toBe(9_007_199_254_740_993n);
    expect(updated.highestModSeq).toBe(42_000n);
    expect(updated.lastSeenUid).toBe(108);

    await store.disconnect();
    expect(fake.state.disconnected).toBe(true);
  });

  it("handles atomic upsertMessage arrivals, no-op replays, and cross-folder moves", async () => {
    const fake = createFakeMailboxPrisma();
    const store = new PrismaMailboxStore(fake.prisma);
    const inbox = await store.getOrCreateFolder("acct-1", "INBOX");
    const receipts = await store.getOrCreateFolder("acct-1", "Receipts");
    const parsed = sampleParsedEmail("msg-stable-1");

    const arrived = await store.upsertMessage({
      accountId: "acct-1",
      folderId: inbox.id,
      folderPath: inbox.folderPath,
      currentUid: 55,
      s3RawKey: "mailbox/acct-1/abc123def456.eml",
      rawBody: parsed.bodyText,
      parsed,
    });
    expect(arrived.outcome).toBe("arrived");
    expect(arrived.event?.kind).toBe("message.arrived");
    expect(arrived.event?.eventSeq).toBe(1n);
    expect(arrived.message.eventSeq).toBe(1n);
    expect(arrived.message.toAddresses).toEqual([
      "jerred@example.com",
      "receipts@example.com",
    ]);
    expect(arrived.message.xSpamHeadersJson).toEqual({
      "x-spam-score": ["0.1"],
      "x-spam-flag": ["NO"],
    });

    const unchanged = await store.upsertMessage({
      accountId: "acct-1",
      folderId: inbox.id,
      folderPath: inbox.folderPath,
      currentUid: 55,
      s3RawKey: "mailbox/acct-1/abc123def456.eml",
      rawBody: parsed.bodyText,
      parsed,
    });
    expect(unchanged.outcome).toBe("unchanged");
    expect(unchanged.event).toBeUndefined();

    const moved = await store.upsertMessage({
      accountId: "acct-1",
      folderId: receipts.id,
      folderPath: receipts.folderPath,
      currentUid: 12,
      s3RawKey: "mailbox/acct-1/abc123def456.eml",
      rawBody: parsed.bodyText,
      parsed,
    });
    expect(moved.outcome).toBe("moved");
    expect(moved.event?.kind).toBe("message.moved");
    expect(moved.event?.fromFolderPath).toBe("INBOX");
    expect(moved.event?.toFolderPath).toBe("Receipts");
    expect(moved.event?.eventSeq).toBe(2n);
    expect(moved.message.folderId).toBe(receipts.id);
    expect(moved.message.folderPath).toBe("Receipts");
    expect(moved.message.currentUid).toBe(12);
    expect(moved.message.eventSeq).toBe(2n);
    const detail = await store.getMessage(moved.message.id);
    expect(detail?.rawBody).toBe(parsed.bodyText);

    const events = await store.listEventsSince(0n);
    expect(events.map((e) => [e.eventSeq, e.kind])).toEqual([
      [1n, "message.arrived"],
      [2n, "message.moved"],
    ]);
    expect(fake.state.transactionCount).toBe(3);
  });

  it("enforces idempotency in recordAction including concurrent P2002 races", async () => {
    const fake = createFakeMailboxPrisma();
    const store = new PrismaMailboxStore(fake.prisma);

    const entry = {
      idempotencyKey: "move-key-1",
      accountId: "acct-1",
      messageId: "msg-1",
      previousFolder: "INBOX",
      targetFolder: "Receipts",
      reason: "Matched Amazon receipt",
      undoAction: {
        type: "move" as const,
        accountId: "acct-1",
        messageId: "msg-1",
        targetFolder: "INBOX",
      },
      actorConsumerId: "finance-worker",
    };

    const first = await store.recordAction(entry);
    expect(first.deduplicated).toBe(false);
    expect(first.actionLog.undoAction.targetFolder).toBe("INBOX");

    const second = await store.recordAction(entry);
    expect(second.deduplicated).toBe(true);
    expect(second.actionLog.id).toBe(first.actionLog.id);

    fake.state.simulateActionLogRaceOnce = true;
    const raced = await store.recordAction({
      ...entry,
      idempotencyKey: "move-key-race",
    });
    expect(raced.deduplicated).toBe(true);
    expect(raced.actionLog.idempotencyKey).toBe("move-key-race");

    const logs = await store.listActionLogs({ accountId: "acct-1" });
    expect(logs).toHaveLength(2);
  });
});
