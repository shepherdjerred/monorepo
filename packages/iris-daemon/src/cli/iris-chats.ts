import { parseArgs } from "node:util";
import type { ChatMetaOp } from "@shepherdjerred/iris-protocol/approvals";
import { invokeBrokerCli } from "#src/cli/broker-client.ts";

const USAGE = [
  "Usage: iris-chats <subcommand> [options]",
  "",
  "Subcommands:",
  "  list [--tag <name>] [--archived] [--limit N] [--json]",
  "  search <query> [--archived] [--limit N] [--json]",
  "  read <sessionId> [--tail N] [--json]",
  '  create --title "<title>" [--message "<text>"] [--tag <name>] [--run] [--json]',
  '  send <sessionId> "<message>" [--json]',
  "  tag <sessionId> [--add <name>...] [--remove <name>...] [--json]",
].join("\n");

function failUsage(message?: string): never {
  if (message !== undefined) process.stderr.write(`${message}\n`);
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}

function parseOptionalInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    failUsage(
      `Expected integer between ${String(min)} and ${String(max)}, got "${raw}"`,
    );
  }
  return parsed;
}

function requireNonEmpty(value: string | undefined, errorMsg: string): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") failUsage(errorMsg);
  return trimmed;
}

const [rawSubcommand, ...rest] = process.argv.slice(2);
if (
  rawSubcommand === undefined ||
  rawSubcommand === "-h" ||
  rawSubcommand === "--help" ||
  rawSubcommand === "help"
) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}
const subcommand: string = rawSubcommand;

const parsed = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    tag: { type: "string" },
    archived: { type: "boolean", default: false },
    limit: { type: "string" },
    tail: { type: "string" },
    title: { type: "string" },
    message: { type: "string" },
    run: { type: "boolean", default: false },
    add: { type: "string", multiple: true, default: [] },
    remove: { type: "string", multiple: true, default: [] },
    json: { type: "boolean", default: false },
  },
});

type ParsedCli = typeof parsed;

function buildCreateOp(p: ParsedCli): ChatMetaOp {
  const title = requireNonEmpty(p.values.title, "create requires --title");
  return {
    op: "create",
    title,
    ...(p.values.message === undefined ? {} : { message: p.values.message }),
    ...(p.values.tag === undefined ? {} : { tag: p.values.tag }),
    run: p.values.run,
  };
}

function buildSendOp(p: ParsedCli): ChatMetaOp {
  if (p.values.run) {
    failUsage(
      "send does not support --run; messages are delivered for Jerred to review",
    );
  }
  const targetSessionId = requireNonEmpty(
    p.positionals[0],
    "send requires <sessionId> and <message>",
  );
  const rawMessage = p.values.message ?? p.positionals.slice(1).join(" ");
  const message = requireNonEmpty(
    rawMessage,
    "send requires <sessionId> and <message>",
  );
  return {
    op: "send",
    targetSessionId,
    message,
    run: false,
  };
}

function buildOp(cmd: string, p: ParsedCli): ChatMetaOp {
  switch (cmd) {
    case "list":
      return {
        op: "list",
        ...(p.values.tag === undefined ? {} : { tag: p.values.tag }),
        includeArchived: p.values.archived,
        limit: parseOptionalInt(p.values.limit, 50, 1, 200),
      };
    case "search":
      return {
        op: "search",
        query: requireNonEmpty(
          p.positionals.join(" "),
          "search requires a query",
        ),
        includeArchived: p.values.archived,
        limit: parseOptionalInt(p.values.limit, 20, 1, 50),
      };
    case "read":
      return {
        op: "read",
        targetSessionId: requireNonEmpty(
          p.positionals[0],
          "read requires a sessionId",
        ),
        tail: parseOptionalInt(p.values.tail, 20, 1, 100),
      };
    case "create":
      return buildCreateOp(p);
    case "send":
      return buildSendOp(p);
    case "tag":
      return {
        op: "tag",
        targetSessionId: requireNonEmpty(
          p.positionals[0],
          "tag requires a sessionId",
        ),
        add: p.values.add,
        remove: p.values.remove,
      };
    default:
      failUsage(`Unknown subcommand: ${cmd}`);
  }
}

const request = buildOp(subcommand, parsed);
await invokeBrokerCli((ctx) => ({
  action: "chat_meta",
  sessionId: ctx.sessionId,
  idempotencyKey: ctx.idempotencyKey,
  request,
  json: parsed.values.json,
}));
