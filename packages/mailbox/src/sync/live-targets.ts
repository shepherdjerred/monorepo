import {
  createMsGraphTokenRefresher,
  type MsGraphTokenRefresher,
} from "@shepherdjerred/mailbox/transport/ms-graph-auth.ts";
import type { AccountConnectionConfig } from "@shepherdjerred/mailbox/transport/types.ts";

export const MS_GRAPH_POLL_SCOPES = [
  "https://graph.microsoft.com/Mail.ReadWrite",
  "offline_access",
  "User.Read",
] as const;

export type LivePollTarget = {
  readonly account: AccountConnectionConfig;
  readonly tokenRefresher?: MsGraphTokenRefresher;
};

const MS_GRAPH_ACCOUNT_ENV_PAIRS = [
  ["LIVE_EMAIL", "LIVE_REFRESH_TOKEN"],
  ["OUTLOOK_EMAIL", "OUTLOOK_REFRESH_TOKEN"],
] as const;

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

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
    watchedFolders: [
      { folderPath: "INBOX", watchMode: "idle" },
      { folderPath: "Sent Items", watchMode: "headers_only" },
      { folderPath: "Junk Email", watchMode: "rescue_poll" },
      { folderPath: "Suspected Spam", watchMode: "rescue_poll" },
    ],
  };
}

export function resolveLiveTargetsFromEnv(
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
        watchedFolders: [
          { folderPath: "INBOX", watchMode: "idle" },
          { folderPath: "Sent", watchMode: "headers_only" },
          { folderPath: "Spam", watchMode: "rescue_poll" },
          { folderPath: "Suspected Spam", watchMode: "rescue_poll" },
        ],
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
        watchedFolders: [
          { folderPath: "INBOX", watchMode: "idle" },
          { folderPath: "[Gmail]/Sent Mail", watchMode: "headers_only" },
          { folderPath: "[Gmail]/Spam", watchMode: "rescue_poll" },
          { folderPath: "Suspected Spam", watchMode: "rescue_poll" },
        ],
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
