import { isEnabled } from "@shepherdjerred/feature-flags";
import type {
  MailboxAuthMode as PrismaMailboxAuthMode,
  MailboxProvider as PrismaMailboxProvider,
  MailboxTransportKey as PrismaMailboxTransportKey,
} from "#generated/prisma/client.ts";
import { ImapIdleTransport } from "@shepherdjerred/mailbox/transport/imap-idle.ts";
import {
  createMsGraphTokenRefresher,
  MicrosoftGraphTransport,
  type MsGraphTokenRefresher,
} from "@shepherdjerred/mailbox/transport/ms-graph.ts";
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
const MS_GRAPH_POLL_SCOPES = [
  "https://graph.microsoft.com/Mail.ReadWrite",
  "offline_access",
  "User.Read",
] as const;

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

type LivePollTarget = {
  readonly account: AccountConnectionConfig;
  readonly tokenRefresher?: MsGraphTokenRefresher;
};

const MS_GRAPH_ACCOUNT_ENV_PAIRS = [
  ["LIVE_EMAIL", "LIVE_REFRESH_TOKEN"],
  ["OUTLOOK_EMAIL", "OUTLOOK_REFRESH_TOKEN"],
] as const;

function buildMsGraphAccount(emailAddress: string): AccountConnectionConfig {
  return {
    accountId: emailAddress,
    provider: "outlook_live",
    emailAddress,
    imapHost: "outlook.office365.com",
    imapPort: 993,
    authMode: "xoauth2",
    transportKey: "ms_graph",
    credentials: {
      authMode: "xoauth2",
      username: emailAddress,
      accessToken: "",
      scopes: MS_GRAPH_POLL_SCOPES,
    },
    watchedFolders: [{ folderPath: "INBOX", watchMode: "idle" }],
  };
}

function resolveLiveTargetsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  options?: {
    readonly fetchImpl?: typeof fetch | undefined;
    readonly tokenUrl?: string | undefined;
    readonly now?: (() => number) | undefined;
  },
): readonly LivePollTarget[] {
  const targets: LivePollTarget[] = [];

  const fastmailEmail = nonEmpty(env["FASTMAIL_EMAIL"]);
  const fastmailPassword = nonEmpty(env["FASTMAIL_APP_PASSWORD"]);
  if (fastmailEmail !== undefined && fastmailPassword !== undefined) {
    targets.push({
      account: {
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
      },
    });
  }

  const gmailEmail = nonEmpty(env["GMAIL_EMAIL"]);
  const gmailPassword = nonEmpty(env["GMAIL_APP_PASSWORD"]);
  if (gmailEmail !== undefined && gmailPassword !== undefined) {
    targets.push({
      account: {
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
      },
    });
  }

  const msGraphClientId = nonEmpty(env["MS_GRAPH_CLIENT_ID"]);
  if (msGraphClientId !== undefined) {
    for (const [emailKey, tokenKey] of MS_GRAPH_ACCOUNT_ENV_PAIRS) {
      const email = nonEmpty(env[emailKey]);
      const refreshToken = nonEmpty(env[tokenKey]);
      if (email !== undefined && refreshToken !== undefined) {
        targets.push({
          account: buildMsGraphAccount(email),
          tokenRefresher: createMsGraphTokenRefresher({
            clientId: msGraphClientId,
            refreshToken,
            fetchImpl: options?.fetchImpl,
            tokenUrl: options?.tokenUrl,
            now: options?.now,
          }),
        });
      }
    }
  }

  return targets;
}

export function resolveLiveAccountsFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): readonly AccountConnectionConfig[] {
  return resolveLiveTargetsFromEnv(env).map((target) => target.account);
}

export type LivePollerHandle = {
  readonly stop: () => void;
};

export type StartMailboxLivePollerOptions = {
  readonly prisma: AccountUpsertPrismaClient;
  readonly store: MailboxStore;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly transport?: MailboxTransport;
  readonly msGraphTransport?: MailboxTransport;
  readonly fetchImpl?: typeof fetch;
  readonly tokenUrl?: string;
  readonly now?: () => number;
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

type SyncLiveTargetDeps = {
  readonly prisma: AccountUpsertPrismaClient;
  readonly syncEngine: MailboxSyncEngine;
  readonly imapTransport: MailboxTransport;
  readonly msGraphTransport: MailboxTransport;
};

async function syncLiveTarget(
  target: LivePollTarget,
  deps: SyncLiveTargetDeps,
): Promise<void> {
  const { account, tokenRefresher } = target;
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

  if (tokenRefresher !== undefined && account.transportKey === "ms_graph") {
    const accessToken = await tokenRefresher.getAccessToken();
    await deps.syncEngine.syncFolder(
      {
        ...account,
        accountId: row.id,
        credentials: {
          authMode: "xoauth2",
          username: account.emailAddress,
          accessToken,
          scopes: MS_GRAPH_POLL_SCOPES,
        },
      },
      deps.msGraphTransport,
      "INBOX",
      "idle",
    );
    return;
  }

  await deps.syncEngine.syncFolder(
    { ...account, accountId: row.id },
    deps.imapTransport,
    "INBOX",
    "idle",
  );
}

export function startMailboxLivePoller(
  options: StartMailboxLivePollerOptions,
): LivePollerHandle {
  const targets = resolveLiveTargetsFromEnv(options.env ?? Bun.env, {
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

      for (const target of targets) {
        if (isStopped()) break;
        try {
          await syncLiveTarget(target, {
            prisma: options.prisma,
            syncEngine,
            imapTransport,
            msGraphTransport,
          });
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          console.error(
            `[mailbox-poller] sync failed for ${target.account.provider} (${target.account.emailAddress}): ${detail}`,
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
