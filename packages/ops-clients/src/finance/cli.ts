import { parseArgs } from "node:util";
import { z } from "zod";
import { UpstreamError, type Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { FinanceClient, MAX_TRANSACTIONS } from "./client.ts";
import {
  accounts,
  cashFlow,
  summary,
  transactions,
  type FinanceOutput,
} from "./commands.ts";

const EXIT_ERROR = 2;

const FINANCE_READ_HELP = `Read Finance (no command here changes data; add --json for data):
  summary                                 Net worth, assets and debt, with the date they are from
  accounts                                Every account, its balance and how fresh it is
  transactions [--search <text>] [--account <id>] [--category <name>] [--month <YYYY-MM>] [--limit <1-${String(MAX_TRANSACTIONS)}>]
                                          Newest transactions first (default limit 50)
  cashflow [--month <YYYY-MM>]             One month's income and spending (default: this month)`;

const common = {
  json: z.boolean().default(false),
  url: z.url().optional(),
};
const MonthSchema = z
  .string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u, "--month is YYYY-MM");
const InvocationSchema = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("summary"), ...common }),
  z.strictObject({ command: z.literal("accounts"), ...common }),
  z.strictObject({
    command: z.literal("transactions"),
    ...common,
    search: z.string().min(1).optional(),
    account: z.string().min(1).optional(),
    category: z.string().min(1).optional(),
    month: MonthSchema.optional(),
    limit: z.coerce.number().int().min(1).max(MAX_TRANSACTIONS).default(50),
  }),
  z.strictObject({
    command: z.literal("cashflow"),
    ...common,
    month: MonthSchema.optional(),
  }),
]);
type Invocation = z.infer<typeof InvocationSchema>;

const READ_COMMANDS: ReadonlySet<string> = new Set<Invocation["command"]>([
  "summary",
  "accounts",
  "transactions",
  "cashflow",
]);

function parseInvocation(command: string, args: string[]): Invocation {
  const { values } = parseArgs({
    args,
    options: {
      json: { type: "boolean" },
      url: { type: "string" },
      search: { type: "string" },
      account: { type: "string" },
      category: { type: "string" },
      limit: { type: "string" },
      month: { type: "string" },
    },
  });
  const parsed = InvocationSchema.safeParse({ command, ...values });
  if (!parsed.success) throw new TypeError(z.prettifyError(parsed.error));
  return parsed.data;
}

function run(client: FinanceClient, input: Invocation): Promise<FinanceOutput> {
  switch (input.command) {
    case "summary":
      return summary(client);
    case "accounts":
      return accounts(client);
    case "transactions":
      return transactions(client, {
        accountId: input.account,
        category: input.category,
        search: input.search,
        month: input.month,
        limit: input.limit,
      });
    case "cashflow":
      return cashFlow(client, input.month);
  }
}

function reportError(message: string): void {
  console.error(`Error: ${message}`);
  process.exitCode = EXIT_ERROR;
}

/** Run a read command. Returns false for a command that is toolkit's own. */
export async function runFinanceRead(
  command: string | undefined,
  args: string[],
  options: { readonly defaultUrl: string; readonly fetchFn?: Fetch },
): Promise<boolean> {
  if (command === undefined || !READ_COMMANDS.has(command)) return false;
  await readFinance(command, args, options);
  return true;
}

async function readFinance(
  command: string,
  args: string[],
  options: { readonly defaultUrl: string; readonly fetchFn?: Fetch },
): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(`${FINANCE_READ_HELP}\n`);
    return;
  }
  let invocation: Invocation;
  try {
    invocation = parseInvocation(command, args);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    reportError(`${error.message}\n${FINANCE_READ_HELP}`);
    return;
  }
  try {
    const client = new FinanceClient(
      invocation.url ?? options.defaultUrl,
      options.fetchFn ?? fetch,
    );
    const output = await run(client, invocation);
    process.stdout.write(
      `${invocation.json ? JSON.stringify(output.json, null, 2) : output.text}\n`,
    );
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    reportError(error.message);
  }
}
