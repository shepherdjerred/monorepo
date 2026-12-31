import type {
  MailboxAuthMode,
  MailboxProvider,
  MailboxTransportKey,
  WatchedFolderConfig,
} from "./types.ts";

export type MailboxAccountPreset = {
  readonly emailAddress: string;
  readonly displayName: string;
  readonly provider: MailboxProvider;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly authMode: MailboxAuthMode;
  readonly transportKey: MailboxTransportKey;
  readonly fallbackTransportKey?: MailboxTransportKey;
  readonly defaultQuarantineFolder: string;
  readonly watchedFolders: readonly WatchedFolderConfig[];
};

function createOutlookLivePreset(emailAddress: string): MailboxAccountPreset {
  return {
    emailAddress,
    displayName: `Outlook Live (${emailAddress})`,
    provider: "outlook_live",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    authMode: "xoauth2",
    transportKey: "imap_idle",
    fallbackTransportKey: "ms_graph",
    defaultQuarantineFolder: "Suspected Spam",
    watchedFolders: [
      { folderPath: "INBOX", watchMode: "idle" },
      { folderPath: "Junk", watchMode: "rescue_poll" },
      { folderPath: "Suspected Spam", watchMode: "headers_only" },
    ],
  };
}

export const MAILBOX_ACCOUNT_PRESETS: readonly MailboxAccountPreset[] = [
  {
    emailAddress: "root@sjer.red",
    displayName: "Fastmail (root@sjer.red)",
    provider: "fastmail",
    imapHost: "imap.fastmail.com",
    imapPort: 993,
    authMode: "app_password",
    transportKey: "imap_idle",
    defaultQuarantineFolder: "Suspected Spam",
    watchedFolders: [
      { folderPath: "INBOX", watchMode: "idle" },
      { folderPath: "Sent", watchMode: "headers_only" },
      { folderPath: "Junk", watchMode: "rescue_poll" },
      { folderPath: "Suspected Spam", watchMode: "headers_only" },
    ],
  },
  {
    emailAddress: "shepherdjerred@gmail.com",
    displayName: "Gmail (shepherdjerred@gmail.com)",
    provider: "gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    authMode: "xoauth2",
    transportKey: "imap_idle",
    defaultQuarantineFolder: "Suspected Spam",
    watchedFolders: [
      // Gmail strictly watches INBOX (never [Gmail]/All Mail) so archived/sent mail never fires spurious arrivals.
      // Finance mail in All Mail is read by the separate archive pass (sync/archive-sync.ts), which never moves a stored message.
      { folderPath: "INBOX", watchMode: "idle" },
      { folderPath: "[Gmail]/Spam", watchMode: "rescue_poll" },
      { folderPath: "Suspected Spam", watchMode: "headers_only" },
    ],
  },
  createOutlookLivePreset("jsheph032010@live.com"),
  createOutlookLivePreset("riotshielder@outlook.com"),
  {
    emailAddress: "jshepherd43@gatech.edu",
    displayName: "Georgia Tech M365 (jshepherd43@gatech.edu)",
    provider: "outlook_m365",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    authMode: "xoauth2",
    transportKey: "ms_graph",
    fallbackTransportKey: "imap_idle",
    defaultQuarantineFolder: "Suspected Spam",
    watchedFolders: [
      { folderPath: "INBOX", watchMode: "idle" },
      { folderPath: "Junk Email", watchMode: "rescue_poll" },
      { folderPath: "Suspected Spam", watchMode: "headers_only" },
    ],
  },
] as const;

export function getProviderPresetByEmail(
  emailAddress: string,
): MailboxAccountPreset | undefined {
  const normalized = emailAddress.trim().toLowerCase();
  return MAILBOX_ACCOUNT_PRESETS.find(
    (preset) => preset.emailAddress.toLowerCase() === normalized,
  );
}

/**
 * Returns the provider's native spam/junk folder path so moving a message there
 * feeds the provider's built-in spam filter (Fastmail Bayes, Gmail Spam, Outlook Junk).
 */
export function getNativeSpamFolder(provider: MailboxProvider): string {
  switch (provider) {
    case "fastmail": {
      return "Spam";
    }
    case "gmail": {
      return "[Gmail]/Spam";
    }
    case "outlook_live":
    case "outlook_m365": {
      return "Junk Email";
    }
  }
}
