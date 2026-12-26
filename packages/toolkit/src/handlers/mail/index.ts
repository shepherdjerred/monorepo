import { parseArgs } from "node:util";
import { z } from "zod";
import {
  MailStatusFilterSchema,
  cancelMailMessage,
  getMailMessage,
  listMailMessages,
  retryMailMessage,
  type MailMessageDetail,
  type MailMessageSummary,
} from "#lib/mail/client.ts";

const LimitSchema = z.coerce.number().int().min(1).max(200);
const OffsetSchema = z.coerce.number().int().nonnegative();

const MAIL_HELP = `toolkit mail list [--status <queued|sending|retrying|sent|failed|active|all>] [--client <id>] [--tag <tag>] [--q <text>] [--limit <1-200>] [--offset <N>] [--url <url>] [--json]
toolkit mail show <id> [--url <url>] [--json]
toolkit mail retry <id> [--url <url>] [--json]
toolkit mail cancel <id> [--reason <text>] [--url <url>] [--json]

Environment: MAIL_URL (defaults to https://mail.tailnet-1a49.ts.net)`;

function printSummary(message: MailMessageSummary): void {
  const tag = message.tag === null ? "" : ` [${message.tag}]`;
  console.log(
    `${message.status.toUpperCase()} ${message.id} (${message.clientId})${tag} — ${message.subject}`,
  );
  console.log(
    `  to=${message.toHeader} created=${message.createdAt} attempts=${String(message.attemptCount)}`,
  );
  if (message.lastError !== null) {
    console.log(`  error=${message.lastError}`);
  }
}

function printDetail(detail: MailMessageDetail): void {
  printSummary(detail);
  console.log(`  from=${detail.fromHeader}`);
  console.log(`  protocol=${detail.protocol} rfc=${detail.rfcMessageId}`);
  if (detail.sentAt !== null) console.log(`  sent=${detail.sentAt}`);
  if (detail.failedAt !== null) console.log(`  failed=${detail.failedAt}`);
  if (detail.attempts.length === 0) {
    console.log("  attempts: none");
    return;
  }
  console.log(`  attempts (${String(detail.attempts.length)}):`);
  for (const attempt of detail.attempts) {
    const code =
      attempt.smtpCode === null ? "" : ` smtp=${String(attempt.smtpCode)}`;
    const err = attempt.error === null ? "" : ` error=${attempt.error}`;
    console.log(
      `    #${String(attempt.attemptNumber)} ${attempt.outcome} (${String(attempt.durationMs)}ms)${code}${err}`,
    );
  }
}

type IdCommandArgs = {
  readonly help: boolean;
  readonly json: boolean;
  readonly url: string | undefined;
  readonly reason: string | undefined;
  readonly id: string;
};

function parseIdArgs(
  args: string[],
  usage: string,
  allowReason = false,
): IdCommandArgs | null {
  const { values, positionals } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      url: { type: "string" },
      ...(allowReason ? { reason: { type: "string" as const } } : {}),
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(MAIL_HELP);
    return null;
  }
  const id = positionals[0];
  if (id === undefined) {
    throw new Error(`Usage: ${usage}`);
  }
  const reason =
    "reason" in values && typeof values.reason === "string"
      ? values.reason
      : undefined;
  return { help: false, json: values.json, url: values.url, reason, id };
}

async function handleList(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      url: { type: "string" },
      status: { type: "string" },
      client: { type: "string" },
      tag: { type: "string" },
      q: { type: "string" },
      limit: { type: "string" },
      offset: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    console.log(MAIL_HELP);
    return;
  }
  const status =
    values.status === undefined
      ? undefined
      : MailStatusFilterSchema.parse(values.status);
  const limit =
    values.limit === undefined ? undefined : LimitSchema.parse(values.limit);
  const offset =
    values.offset === undefined ? undefined : OffsetSchema.parse(values.offset);

  const response = await listMailMessages(
    {
      ...(status === undefined ? {} : { status }),
      ...(values.client === undefined ? {} : { clientId: values.client }),
      ...(values.tag === undefined ? {} : { tag: values.tag }),
      ...(values.q === undefined ? {} : { q: values.q }),
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    },
    values.url,
  );
  if (values.json) {
    console.log(JSON.stringify(response, null, 2));
    return;
  }
  if (response.items.length === 0) {
    console.log("No messages matched.");
    return;
  }
  for (const item of response.items) printSummary(item);
  if (response.total > response.items.length) {
    console.log(
      `Showing ${String(response.items.length)} of ${String(response.total)} messages.`,
    );
  }
}

async function handleShow(args: string[]): Promise<void> {
  const parsed = parseIdArgs(
    args,
    "toolkit mail show <id> [--url <url>] [--json]",
  );
  if (parsed === null) return;
  const detail = await getMailMessage(parsed.id, parsed.url);
  if (parsed.json) console.log(JSON.stringify(detail, null, 2));
  else printDetail(detail);
}

async function handleRetry(args: string[]): Promise<void> {
  const parsed = parseIdArgs(
    args,
    "toolkit mail retry <id> [--url <url>] [--json]",
  );
  if (parsed === null) return;
  const result = await retryMailMessage(parsed.id, parsed.url);
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(
      `Retried message ${result.message.id} (status: ${result.message.status}, next attempt: ${result.message.nextAttemptAt})`,
    );
  }
}

async function handleCancel(args: string[]): Promise<void> {
  const parsed = parseIdArgs(
    args,
    "toolkit mail cancel <id> [--reason <text>] [--url <url>] [--json]",
    true,
  );
  if (parsed === null) return;
  const result = await cancelMailMessage(parsed.id, parsed.reason, parsed.url);
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else {
    const note =
      result.message.lastError === null ? "" : ` — ${result.message.lastError}`;
    console.log(
      `Cancelled message ${result.message.id} (status: ${result.message.status})${note}`,
    );
  }
}

export async function handleMailCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help"
  ) {
    console.log(MAIL_HELP);
    return;
  }
  switch (subcommand) {
    case "list":
      await handleList(args);
      return;
    case "show":
      await handleShow(args);
      return;
    case "retry":
      await handleRetry(args);
      return;
    case "cancel":
      await handleCancel(args);
      return;
    default:
      throw new Error(`Unknown mail subcommand: ${subcommand}`);
  }
}
