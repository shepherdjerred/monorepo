import { isEnabled } from "@shepherdjerred/feature-flags";
import type {
  MailboxAuthMode as PrismaMailboxAuthMode,
  MailboxProvider as PrismaMailboxProvider,
  MailboxTransportKey as PrismaMailboxTransportKey,
} from "#generated/prisma/client.ts";
import { ImapIdleTransport } from "@shepherdjerred/mailbox/transport/imap-idle.ts";
import { connectTlsImapSession } from "@shepherdjerred/mailbox/transport/tls-imap-driver.ts";
import type {
  AccountConnectionConfig,
  MailboxTransport,
} from "@shepherdjerred/mailbox/transport/types.ts";
import {
  InProcessEventHub,
  type MailboxStore,
  type RawEmailObjectStore,
} from "./store-types.ts";
import { MailboxSyncEngine } from "./sync-engine.ts";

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

const NOOP_OBJECT_STORE: RawEmailObjectStore = {
  putRawEmail: () => Promise.resolve(),
  getRawEmail: () => Promise.resolve(undefined),
};

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

export function resolveLiveAccountsFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): readonly AccountConnectionConfig[] {
  const accounts: AccountConnectionConfig[] = [];

  const fastmailEmail = nonEmpty(env["FASTMAIL_EMAIL"]);
  const fastmailPassword = nonEmpty(env["FASTMAIL_APP_PASSWORD"]);
  if (fastmailEmail !== undefined && fastmailPassword !== undefined) {
    accounts.push({
      accountId: fastmailEmail,
      provider: "fastmail",
      emailAddress: fastmailEmail,
      imapHost: "imap.fastmail.com",
      imapPort: 993,
      authMode: "app_password",
      transportKey: "imap_idle",
      credentials: {
        authMode: "app_password",
        username: fastmailEmail,
        password: fastmailPassword,
      },
      watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
    });
  }

  const gmailEmail = nonEmpty(env["GMAIL_EMAIL"]);
  const gmailPassword = nonEmpty(env["GMAIL_APP_PASSWORD"]);
  if (gmailEmail !== undefined && gmailPassword !== undefined) {
    accounts.push({
      accountId: gmailEmail,
      provider: "gmail",
      emailAddress: gmailEmail,
      imapHost: "imap.gmail.com",
      imapPort: 993,
      authMode: "app_password",
      transportKey: "imap_idle",
      credentials: {
        authMode: "app_password",
        username: gmailEmail,
        password: gmailPassword,
      },
      watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
    });
  }

  return accounts;
}

export type LivePollerHandle = {
  readonly stop: () => void;
};

export type StartMailboxLivePollerOptions = {
  readonly prisma: AccountUpsertPrismaClient;
  readonly store: MailboxStore;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly transport?: MailboxTransport;
  readonly initialDelayMs?: number;
  readonly intervalMs?: number;
  readonly checkSyncEnabled?: () => Promise<boolean>;
};

async function defaultCheckSyncEnabled(): Promise<boolean> {
  try {
    const result = await isEnabled("mailbox-sync-enabled", {
      targetingKey: "mailbox-poller",
      default: false,
    });
    return result.value;
  } catch {
    return false;
  }
}

export function startMailboxLivePoller(
  options: StartMailboxLivePollerOptions,
): LivePollerHandle {
  const accounts = resolveLiveAccountsFromEnv(options.env);
  if (accounts.length === 0) {
    return {
      stop: () => {
        // Nothing scheduled when no live accounts are configured.
      },
    };
  }

  const transport =
    options.transport ??
    new ImapIdleTransport({ connect: connectTlsImapSession });
  const syncEngine = new MailboxSyncEngine({
    store: options.store,
    objectStore: NOOP_OBJECT_STORE,
    eventHub: new InProcessEventHub(),
  });
  const checkEnabled = options.checkSyncEnabled ?? defaultCheckSyncEnabled;
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  let stopped = false;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isStopped = () => stopped;

  const scheduleNext = (delayMs: number) => {
    if (isStopped()) return;
    timer = setTimeout(() => {
      void runPollCycle();
    }, delayMs);
  };

  const runPollCycle = async () => {
    if (inFlight || isStopped()) return;
    inFlight = true;
    try {
      const enabled = await checkEnabled();
      if (!enabled) return;

      for (const account of accounts) {
        if (isStopped()) break;
        try {
          const row = await options.prisma.mailboxAccount.upsert({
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
          await syncEngine.syncFolder(
            { ...account, accountId: row.id },
            transport,
            "INBOX",
            "idle",
          );
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          console.error(
            `[mailbox-poller] sync failed for ${account.provider} (${account.emailAddress}): ${detail}`,
          );
        }
      }
    } finally {
      inFlight = false;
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
  };
}
