import { parseArgs } from "node:util";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import type {
  TRPCBuiltRouter,
  TRPCDefaultErrorShape,
  TRPCMutationProcedure,
  TRPCQueryProcedure,
} from "@trpc/server";
import { z } from "zod";
import { timedFetch } from "#lib/trpc-link.ts";

const MailStatusFilterSchema = z.enum([
  "queued",
  "sending",
  "retrying",
  "sent",
  "failed",
  "active",
  "all",
]);
type MailStatusFilter = z.infer<typeof MailStatusFilterSchema>;

const MailAttemptViewSchema = z.looseObject({
  attemptNumber: z.number().int().positive(),
  durationMs: z.number().int().nonnegative(),
  outcome: z.string(),
  smtpCode: z.number().int().nullable(),
  error: z.string().nullable(),
});

const MailMessageViewSchema = z.looseObject({
  id: z.string().min(1),
  clientId: z.string().min(1),
  protocol: z.string(),
  rfcMessageId: z.string(),
  fromHeader: z.string(),
  toHeader: z.string(),
  subject: z.string(),
  tag: z.string().nullable(),
  status: z.string(),
  attemptCount: z.number().int().nonnegative(),
  nextAttemptAt: z.string(),
  createdAt: z.string(),
  sentAt: z.string().nullable(),
  failedAt: z.string().nullable(),
  lastError: z.string().nullable(),
});
type MailMessageSummary = z.infer<typeof MailMessageViewSchema>;

const MailMessageDetailViewSchema = MailMessageViewSchema.extend({
  attempts: z.array(MailAttemptViewSchema),
});
type MailMessageDetail = z.infer<typeof MailMessageDetailViewSchema>;

const MailMessagesPageSchema = z.object({
  items: z.array(MailMessageViewSchema),
  total: z.number().int().nonnegative(),
});
const MailMessageActionSchema = z.object({
  message: MailMessageDetailViewSchema,
});
const TrpcStatusSchema = z.object({ httpStatus: z.number().optional() });
const LimitSchema = z.coerce.number().int().min(1).max(200);
const OffsetSchema = z.coerce.number().int().nonnegative();

type MailListQuery = {
  status?: MailStatusFilter | undefined;
  clientId?: string | undefined;
  tag?: string | undefined;
  q?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
};

type MailAdminClientRouter = TRPCBuiltRouter<
  {
    ctx: object;
    meta: object;
    errorShape: TRPCDefaultErrorShape;
    transformer: false;
  },
  {
    messages: {
      list: TRPCQueryProcedure<{
        input: MailListQuery;
        output: unknown;
        meta: object;
      }>;
      get: TRPCQueryProcedure<{
        input: { id: string };
        output: unknown;
        meta: object;
      }>;
      retry: TRPCMutationProcedure<{
        input: { id: string };
        output: unknown;
        meta: object;
      }>;
      cancel: TRPCMutationProcedure<{
        input: { id: string; reason?: string | undefined };
        output: unknown;
        meta: object;
      }>;
    };
  }
> & { readonly __wireContract?: never };

const MAIL_TIMEOUT_MS = 15_000;

const MAIL_HELP = `toolkit mail list [--status <queued|sending|retrying|sent|failed|active|all>] [--client <id>] [--tag <tag>] [--q <text>] [--limit <1-200>] [--offset <N>] [--url <url>] [--json]
toolkit mail show <id> [--url <url>] [--json]
toolkit mail retry <id> [--url <url>] [--json]
toolkit mail cancel <id> [--reason <text>] [--url <url>] [--json]

Environment: MAIL_URL (defaults to https://mail.tailnet-1a49.ts.net)`;

function mailClient(urlOverride?: string) {
  const origin = z
    .url()
    .parse(urlOverride ?? Bun.env["MAIL_URL"] ?? APP_HOSTS.mail)
    .replace(/\/$/u, "");
  return createTRPCClient({
    router: routerType<MailAdminClientRouter>(),
    links: [
      httpLink({
        url: `${origin}/trpc`,
        fetch: timedFetch(MAIL_TIMEOUT_MS),
      }),
    ],
  });
}

async function callMailApi<T>(
  request: () => Promise<unknown>,
  schema: z.ZodType<T>,
): Promise<T> {
  try {
    return schema.parse(await request());
  } catch (error) {
    if (error instanceof TRPCClientError) {
      const data: unknown = error.data;
      const status = TrpcStatusSchema.safeParse(data).data?.httpStatus;
      throw new Error(
        `Mail API returned ${String(status ?? error.message)}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}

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
  return { json: values.json, url: values.url, reason, id };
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

  const query: MailListQuery = {
    ...(status === undefined ? {} : { status }),
    ...(values.client === undefined ? {} : { clientId: values.client }),
    ...(values.tag === undefined ? {} : { tag: values.tag }),
    ...(values.q === undefined ? {} : { q: values.q }),
    ...(limit === undefined ? {} : { limit }),
    ...(offset === undefined ? {} : { offset }),
  };
  const response = await callMailApi(
    () => mailClient(values.url).messages.list.query(query),
    MailMessagesPageSchema,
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
  const detail = await callMailApi(
    () => mailClient(parsed.url).messages.get.query({ id: parsed.id }),
    MailMessageDetailViewSchema,
  );
  if (parsed.json) console.log(JSON.stringify(detail, null, 2));
  else printDetail(detail);
}

async function handleRetry(args: string[]): Promise<void> {
  const parsed = parseIdArgs(
    args,
    "toolkit mail retry <id> [--url <url>] [--json]",
  );
  if (parsed === null) return;
  const result = await callMailApi(
    () => mailClient(parsed.url).messages.retry.mutate({ id: parsed.id }),
    MailMessageActionSchema,
  );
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
  const result = await callMailApi(
    () =>
      mailClient(parsed.url).messages.cancel.mutate({
        id: parsed.id,
        ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
      }),
    MailMessageActionSchema,
  );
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
