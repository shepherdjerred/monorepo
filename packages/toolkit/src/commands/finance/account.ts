import { parseArgs } from "node:util";
import { z } from "zod";

const USAGE = `toolkit finance account <command> [--json] [--url URL]

  list                                       Every account, with status and id
  status <account> <active|closed|excluded> --reason TEXT
  balance <account> <dollars> [--date YYYY-MM-DD]
  merge <from> <into>                        Move transactions, exclude <from>

<account> is an id or an exact name. closed keeps history; excluded never counts.`;

const AccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  status: z.enum(["active", "closed", "excluded"]),
  statusReason: z.string().nullable(),
  balance: z.number(),
  lastSyncedAt: z.string().nullable(),
});
type Account = z.infer<typeof AccountSchema>;

const MergeSchema = z.object({
  into: AccountSchema,
  movedTransactions: z.number(),
});

const ErrorSchema = z.object({
  error: z.object({ message: z.string() }),
});

type AccountCommandDeps = {
  readonly baseUrl: string;
  readonly fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  readonly out: (line: string) => void;
};

async function call<T>(
  deps: AccountCommandDeps,
  schema: z.ZodType<T>,
  procedure: string,
  input?: Readonly<Record<string, string>>,
): Promise<T> {
  const response = await deps.fetchFn(
    `${deps.baseUrl}/trpc/accounts.${procedure}`,
    input === undefined
      ? { headers: { accept: "application/json" } }
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
  );
  const body: unknown = await response.json();
  if (!response.ok) {
    const failure = ErrorSchema.safeParse(body);
    throw new Error(
      `Finance refused accounts.${procedure} (HTTP ${String(response.status)}): ${failure.success ? failure.data.error.message : "no message"}`,
    );
  }
  return z.object({ result: z.object({ data: schema }) }).parse(body).result
    .data;
}

function findAccount(accounts: readonly Account[], query: string): Account {
  const byId = accounts.find((account) => account.id === query);
  if (byId !== undefined) return byId;
  const named = accounts.filter((account) => account.name === query);
  const [only] = named;
  if (only === undefined) throw new Error(`No account named "${query}"`);
  if (named.length > 1) {
    throw new Error(`"${query}" matches ${String(named.length)}; use an id`);
  }
  return only;
}

function describeAccount(account: Account): string {
  const reason =
    account.statusReason === null ? "" : `  (${account.statusReason})`;
  return `${account.status.padEnd(8)}  ${account.balance.toFixed(2).padStart(12)}  ${account.id}  ${account.name}${reason}`;
}

function required(value: string | undefined, name: string): string {
  if (value === undefined || value === "") {
    throw new Error(`Missing ${name}.\n\n${USAGE}`);
  }
  return value;
}

export async function runAccountCommand(
  args: readonly string[],
  deps: AccountCommandDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      reason: { type: "string" },
      date: { type: "string" },
      url: { type: "string" },
    },
    allowPositionals: true,
  });
  const [command, first, second] = positionals;
  if (command === undefined || values.help) {
    deps.out(USAGE);
    return;
  }

  const accounts = await call(deps, z.array(AccountSchema), "all");
  const print = (data: unknown, lines: readonly string[]) => {
    if (values.json) deps.out(JSON.stringify(data, null, 2));
    else for (const line of lines) deps.out(line);
  };
  const target = () => findAccount(accounts, required(first, "<account>"));

  switch (command) {
    case "list":
      print(
        accounts,
        accounts.map((account) => describeAccount(account)),
      );
      return;
    case "status": {
      const updated = await call(deps, AccountSchema, "setStatus", {
        id: target().id,
        status: required(second, "<status>"),
        reason: required(values.reason, "--reason"),
      });
      print(updated, [describeAccount(updated)]);
      return;
    }
    case "balance": {
      const updated = await call(deps, AccountSchema, "setBalance", {
        id: target().id,
        balance: required(second, "<dollars>"),
        date: values.date ?? new Date().toLocaleDateString("en-CA"),
      });
      print(updated, [describeAccount(updated)]);
      return;
    }
    case "merge": {
      const into = findAccount(accounts, required(second, "<into>"));
      const merged = await call(deps, MergeSchema, "merge", {
        fromId: target().id,
        intoId: into.id,
      });
      print(merged, [
        `Moved ${String(merged.movedTransactions)} transactions into ${merged.into.name}`,
      ]);
      return;
    }
    default:
      throw new Error(`Unknown account command "${command}".\n\n${USAGE}`);
  }
}

/** Runs the command and returns its exit code. */
export async function handleAccountCommand(
  args: readonly string[],
  defaultUrl: string,
): Promise<number> {
  const urlAt = args.indexOf("--url");
  const baseUrl = (urlAt === -1 ? undefined : args[urlAt + 1]) ?? defaultUrl;
  try {
    await runAccountCommand(args, {
      baseUrl: baseUrl.replace(/\/+$/u, ""),
      fetchFn: (url, init) => globalThis.fetch(url, init),
      out: (line) => {
        console.log(line);
      },
    });
    return 0;
  } catch (error) {
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }
}
