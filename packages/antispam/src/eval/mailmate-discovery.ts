import path from "node:path";
import { extractEmailAddress } from "@shepherdjerred/antispam/engine/header-utils.ts";
import { parseEmlHeadersAndBody } from "./eml-loader.ts";

const SKIPPED_MAILBOXES = new Set([
  "alerts.mailbox",
  "media.mailbox",
  "pagerduty.mailbox",
  "bugsink.mailbox",
  "npm.mailbox",
  "dmarc.mailbox",
  "econet.mailbox",
  "calendar.mailbox",
  "trash.mailbox",
  "deleted.mailbox",
]);
const SENT_MAILBOXES = new Set([
  "sent.mailbox",
  "sent items.mailbox",
  "sent mail.mailbox",
  "sent messages.mailbox",
]);
const SPAM_MAILBOXES = new Set([
  "spam.mailbox",
  "junk.mailbox",
  "junk email.mailbox",
  "suspected spam.mailbox",
]);
const HAM_MAILBOXES = new Set([
  "inbox.mailbox",
  "archive.mailbox",
  "all mail.mailbox",
]);

export type DiscoveredEml = {
  readonly absolutePath: string;
  readonly sanitizedAccount: string;
  readonly folderDisplay: string;
  readonly category: "sent" | "spam" | "ham";
};

export type SentIndex = {
  readonly recipientsByAccount: Map<string, Set<string>>;
  readonly messageIdsByAccount: Map<string, Set<string>>;
};

function classifyMailboxCategory(
  mailboxSegments: readonly string[],
): "sent" | "spam" | "ham" | null {
  if (mailboxSegments.some((s) => SKIPPED_MAILBOXES.has(s.toLowerCase()))) {
    return null;
  }
  const leaf = mailboxSegments.at(-1)?.toLowerCase();
  if (leaf === undefined) {
    return null;
  }
  if (SENT_MAILBOXES.has(leaf)) {
    return "sent";
  }
  if (SPAM_MAILBOXES.has(leaf)) {
    return "spam";
  }
  return HAM_MAILBOXES.has(leaf) ? "ham" : null;
}

export function extractMessageIds(
  headerValue: string | null | undefined,
): string[] {
  if (headerValue === null || headerValue === undefined) {
    return [];
  }
  const ids: string[] = [];
  for (const match of headerValue.matchAll(/<([^<>\s]+)>/gu)) {
    const id = match[1]?.trim().toLowerCase();
    if (id !== undefined && id.length > 0) {
      ids.push(id);
    }
  }
  return ids;
}

export function getOrCreateSet(
  map: Map<string, Set<string>>,
  key: string,
): Set<string> {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set<string>();
    map.set(key, set);
  }
  return set;
}

export async function discoverMailmateFiles(
  mailmateDir: string,
): Promise<readonly DiscoveredEml[]> {
  const discovered: DiscoveredEml[] = [];
  const accountLabels = new Map<string, string>();
  const glob = new Bun.Glob("**/*.eml");
  for await (const relativePath of glob.scan({
    cwd: mailmateDir,
    onlyFiles: true,
  })) {
    const segments = relativePath.replaceAll("\\", "/").split("/");
    if (segments.length < 3) {
      continue;
    }
    const mailboxSegments = segments
      .slice(1, -1)
      .filter((segment) => segment.toLowerCase() !== "messages");
    const category = classifyMailboxCategory(mailboxSegments);
    if (category === null) {
      continue;
    }
    const accountKey = segments[0] ?? "unknown";
    let sanitizedAccount = accountLabels.get(accountKey);
    if (sanitizedAccount === undefined) {
      sanitizedAccount = `acct-${String(accountLabels.size + 1)}`;
      accountLabels.set(accountKey, sanitizedAccount);
    }
    discovered.push({
      absolutePath: path.join(mailmateDir, relativePath),
      sanitizedAccount,
      folderDisplay: mailboxSegments
        .map((s) => s.replace(/\.mailbox$/iu, ""))
        .join("/"),
      category,
    });
  }
  return discovered;
}

function indexSentHeaders(
  rawBytes: Uint8Array,
  recipients: Set<string>,
  messageIds: Set<string>,
): void {
  const { headers } = parseEmlHeadersAndBody(rawBytes);
  for (const rawHeader of [
    ...(headers.get("to") ?? []),
    ...(headers.get("cc") ?? []),
  ]) {
    for (const part of rawHeader.split(",")) {
      const addr = extractEmailAddress(part);
      if (addr !== null) {
        recipients.add(addr);
      }
    }
  }
  for (const rawId of headers.get("message-id") ?? []) {
    for (const id of extractMessageIds(rawId)) {
      messageIds.add(id);
    }
  }
}

export async function buildSentIndex(
  sentFiles: readonly DiscoveredEml[],
): Promise<SentIndex> {
  const recipientsByAccount = new Map<string, Set<string>>();
  const messageIdsByAccount = new Map<string, Set<string>>();
  for (const file of sentFiles) {
    try {
      const rawBytes = await Bun.file(file.absolutePath).bytes();
      indexSentHeaders(
        rawBytes,
        getOrCreateSet(recipientsByAccount, file.sanitizedAccount),
        getOrCreateSet(messageIdsByAccount, file.sanitizedAccount),
      );
    } catch {
      continue;
    }
  }
  return { recipientsByAccount, messageIdsByAccount };
}
