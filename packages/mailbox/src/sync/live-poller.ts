import { createLogger } from "@shepherdjerred/otel-ts/logger";
import type {
  MailboxAuthMode as PrismaMailboxAuthMode,
  MailboxProvider as PrismaMailboxProvider,
  MailboxTransportKey as PrismaMailboxTransportKey,
} from "#generated/prisma/client.ts";
import {
  createBehaviorConfig,
  readMailboxEnv,
} from "@shepherdjerred/mailbox/config.ts";
import { ImapIdleTransport } from "@shepherdjerred/mailbox/transport/imap-idle.ts";
import { MicrosoftGraphTransport } from "@shepherdjerred/mailbox/transport/ms-graph.ts";
import { connectTlsImapSession } from "@shepherdjerred/mailbox/transport/tls-imap-driver.ts";
import type {
  AccountConnectionConfig,
  MailboxTransport,
} from "@shepherdjerred/mailbox/transport/types.ts";
import { ArchiveSync, type ArchiveConnector } from "./archive-sync.ts";
import {
  MS_GRAPH_POLL_SCOPES,
  resolveLiveTargetsFromEnv,
  type LivePollTarget,
} from "./live-targets.ts";
import {
  createRawEmailObjectStoreFromEnv,
  NOOP_RAW_EMAIL_OBJECT_STORE,
} from "./s3-object-store.ts";
import {
  InProcessEventHub,
  type EventHub,
  type MailboxStore,
  type MarkAsSpamExecutor,
  type MoveExecutor,
  type RawEmailObjectStore,
} from "./store-types.ts";
import { MailboxSyncEngine } from "./sync-engine.ts";

const logger = createLogger({ service: "mailbox", module: "live-poller" });
const DEFAULT_INITIAL_DELAY_MS = 5000;
const DEFAULT_POLL_INTERVAL_MS = 60_000;

export type AccountUpsertPrismaClient = {
  readonly mailboxAccount: {
    readonly upsert: (args: {
      readonly where: { readonly emailAddress: string };
      readonly update: {
        readonly imapHost: string;
        readonly imapPort: number;
        readonly authMode: PrismaMailboxAuthMode;
        readonly transportKey: PrismaMailboxTransportKey;
      };
      readonly create: {
        readonly provider: PrismaMailboxProvider;
        readonly emailAddress: string;
        readonly imapHost: string;
        readonly imapPort: number;
        readonly authMode: PrismaMailboxAuthMode;
        readonly transportKey: PrismaMailboxTransportKey;
      };
    }) => Promise<{ readonly id: string }>;
  };
};

export function resolveLiveAccountsFromEnv(
  env: Readonly<Record<string, string | undefined>> = readMailboxEnv(),
): readonly AccountConnectionConfig[] {
  return resolveLiveTargetsFromEnv(env).map((target) => target.account);
}

export type LivePollerHandle = {
  readonly stop: () => void;
  readonly executeMove?: MoveExecutor | undefined;
  readonly executeMarkAsSpam?: MarkAsSpamExecutor | undefined;
};

export type StartMailboxLivePollerOptions = {
  readonly prisma: AccountUpsertPrismaClient;
  readonly store: MailboxStore;
  readonly objectStore?: RawEmailObjectStore;
  readonly eventHub?: EventHub;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly transport?: MailboxTransport;
  readonly msGraphTransport?: MailboxTransport;
  readonly fetchImpl?: typeof fetch;
  readonly tokenUrl?: string;
  readonly now?: () => number;
  readonly archiveConnect?: ArchiveConnector;
  readonly initialDelayMs?: number;
  readonly intervalMs?: number;
  readonly checkSyncEnabled?: () => Promise<boolean>;
};

async function defaultCheckSyncEnabled(): Promise<boolean> {
  return createBehaviorConfig(true).syncEnabled();
}

type SyncLiveTargetDeps = {
  readonly prisma: AccountUpsertPrismaClient;
  readonly syncEngine: MailboxSyncEngine;
  readonly imapTransport: MailboxTransport;
  readonly msGraphTransport: MailboxTransport;
  readonly archiveSync: ArchiveSync;
  readonly isStopped: () => boolean;
};

async function resolveAccountWithCredentials(
  target: LivePollTarget,
  accountId: string,
): Promise<AccountConnectionConfig> {
  if (
    target.tokenRefresher !== undefined &&
    target.account.transportKey === "ms_graph"
  ) {
    const accessToken = await target.tokenRefresher.getAccessToken();
    return {
      ...target.account,
      accountId,
      credentials: {
        authMode: "xoauth2",
        username: target.account.emailAddress,
        accessToken,
        scopes: MS_GRAPH_POLL_SCOPES,
      },
    };
  }
  return { ...target.account, accountId };
}

function isMissingOptionalFolderError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /nonexistent|doesn't exist|not found|404|NO\b/iu.test(message);
}

async function syncLiveTarget(
  target: LivePollTarget,
  deps: SyncLiveTargetDeps,
): Promise<void> {
  const { account } = target;
  const row = await deps.prisma.mailboxAccount.upsert({
    where: { emailAddress: account.emailAddress },
    update: {
      imapHost: account.imapHost,
      imapPort: account.imapPort,
      authMode: account.authMode,
      transportKey: account.transportKey,
    },
    create: {
      provider: account.provider,
      emailAddress: account.emailAddress,
      imapHost: account.imapHost,
      imapPort: account.imapPort,
      authMode: account.authMode,
      transportKey: account.transportKey,
    },
  });

  const resolvedAccount = await resolveAccountWithCredentials(target, row.id);
  const transport =
    resolvedAccount.transportKey === "ms_graph"
      ? deps.msGraphTransport
      : deps.imapTransport;

  for (const folder of resolvedAccount.watchedFolders) {
    try {
      await deps.syncEngine.syncFolder(
        resolvedAccount,
        transport,
        folder.folderPath,
        folder.watchMode,
      );
    } catch (error) {
      if (folder.watchMode !== "idle" && isMissingOptionalFolderError(error)) {
        continue;
      }
      throw error;
    }
  }

  // The archive search speaks IMAP, so Microsoft accounts skip it. It runs after
  // INBOX, so new mail is recorded there and not in the archive.
  if (resolvedAccount.transportKey !== "ms_graph" && !deps.isStopped()) {
    await deps.archiveSync.runIfDue(resolvedAccount);
  }
}

export function startMailboxLivePoller(
  options: StartMailboxLivePollerOptions,
): LivePollerHandle {
  const targets = resolveLiveTargetsFromEnv(options.env ?? readMailboxEnv(), {
    fetchImpl: options.fetchImpl,
    tokenUrl: options.tokenUrl,
    now: options.now,
  });
  if (targets.length === 0) {
    return {
      stop: () => {
        // Nothing scheduled when no live accounts are configured.
      },
    };
  }

  const imapTransport =
    options.transport ??
    new ImapIdleTransport({ connect: connectTlsImapSession });
  const msGraphTransport =
    options.msGraphTransport ??
    new MicrosoftGraphTransport(
      options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl },
    );
  const eventHub = options.eventHub ?? new InProcessEventHub();
  const objectStore =
    options.objectStore ??
    (options.env === undefined
      ? NOOP_RAW_EMAIL_OBJECT_STORE
      : createRawEmailObjectStoreFromEnv(options.env, options.fetchImpl));
  const syncEngine = new MailboxSyncEngine({
    store: options.store,
    objectStore,
    eventHub,
  });
  const archiveSync = new ArchiveSync({
    store: options.store,
    eventHub,
    connect: options.archiveConnect ?? connectTlsImapSession,
  });
  const targetsByEmail = new Map(
    targets.map((target) => [
      target.account.emailAddress.trim().toLowerCase(),
      target,
    ]),
  );
  const resolveTransportForAccount = async (accountId: string) => {
    const accountRecord = await options.store.getAccount(accountId);
    if (accountRecord === undefined) {
      throw new Error(`MailboxAccount ${accountId} not found`);
    }
    const target = targetsByEmail.get(
      accountRecord.emailAddress.trim().toLowerCase(),
    );
    if (target === undefined) {
      throw new Error(
        `No live transport configured for account ${accountRecord.emailAddress}`,
      );
    }
    const resolvedAccount = await resolveAccountWithCredentials(
      target,
      accountRecord.id,
    );
    const transport =
      resolvedAccount.transportKey === "ms_graph"
        ? msGraphTransport
        : imapTransport;
    return { resolvedAccount, transport };
  };
  const executeMove: MoveExecutor = async (params) => {
    const { resolvedAccount, transport } = await resolveTransportForAccount(
      params.accountId,
    );
    const result = await syncEngine.moveMessageWithAudit(transport, {
      idempotencyKey: params.idempotencyKey,
      account: resolvedAccount,
      messageId: params.messageId,
      targetFolder: params.targetFolder,
      reason: params.reason,
      actorConsumerId: params.actorConsumerId,
    });
    return {
      deduplicated: result.deduplicated,
      actionLog: result.actionLog,
    };
  };
  const executeMarkAsSpam: MarkAsSpamExecutor = async (params) => {
    const { resolvedAccount, transport } = await resolveTransportForAccount(
      params.accountId,
    );
    const result = await syncEngine.markAsSpamWithAudit(transport, {
      idempotencyKey: params.idempotencyKey,
      account: resolvedAccount,
      messageId: params.messageId,
      reason: params.reason,
      actorConsumerId: params.actorConsumerId,
    });
    return {
      deduplicated: result.deduplicated,
      actionLog: result.actionLog,
    };
  };
  const checkEnabled = options.checkSyncEnabled ?? defaultCheckSyncEnabled;
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  let stopped = false;
  let activeCycle: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isStopped = () => stopped;

  const scheduleNext = (delayMs: number) => {
    if (isStopped()) return;
    timer = setTimeout(() => {
      activeCycle ??= runPollCycle();
    }, delayMs);
  };

  const runPollCycle = async () => {
    if (isStopped()) return;
    try {
      const enabled = await checkEnabled();
      if (!enabled) return;

      for (const target of targets) {
        if (isStopped()) break;
        try {
          await syncLiveTarget(target, {
            prisma: options.prisma,
            syncEngine,
            imapTransport,
            msGraphTransport,
            archiveSync,
            isStopped,
          });
        } catch (error) {
          logger.error("mailbox_poller_sync_failed", {
            provider: target.account.provider,
            emailAddress: target.account.emailAddress,
            error,
          });
        }
      }
    } catch (error) {
      logger.error("mailbox_poller_cycle_failed", { error });
    } finally {
      activeCycle = undefined;
      scheduleNext(intervalMs);
    }
  };

  scheduleNext(initialDelayMs);

  return {
    stop: () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
    executeMove,
    executeMarkAsSpam,
  };
}
