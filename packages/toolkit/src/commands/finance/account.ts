import { parseArgs } from "node:util";
import { z } from "zod";
import { callFinance, type FinanceApi } from "./api.ts";

const USAGE = `toolkit finance account <command> [--json] [--url URL]

  list                                       Every account, with status and id
  status <account> <active|closed|excluded> --reason TEXT
  balance <account> <dollars> [--date YYYY-MM-DD] [--credit]
  merge <from> <into>                        Move transactions, exclude <from>

<account> is an id or an exact name. closed keeps history; excluded never counts.
For a card or loan, <dollars> is what you owe. Add --credit if the bank owes you.`;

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

type AccountCommandDeps = FinanceApi & {
  readonly out: (line: string) => void;
};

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

/** Finance stores money owed below zero; people write it without a minus. */
function signedBalance(
  account: Account,
  dollars: string,
  { isCredit }: { readonly isCredit: boolean },
): string {
  const isDebt = account.type === "credit_card" || account.type === "loan";
  if (isCredit && (!isDebt || dollars.startsWith("-"))) {
    throw new Error("--credit is for an amount above zero on a card or loan");
  }
  const isOwed = isDebt && !isCredit && !dollars.startsWith("-");
  return isOwed && Number(dollars) !== 0 ? `-${dollars}` : dollars;
}

export async function runAccountCommand(
  args: readonly string[],
  defaults: AccountCommandDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      reason: { type: "string" },
      date: { type: "string" },
      credit: { type: "boolean", default: false },
      url: { type: "string" },
    },
    allowPositionals: true,
  });
  const baseUrl = (values.url ?? defaults.baseUrl).replace(/\/+$/u, "");
  const deps = { ...defaults, baseUrl };
  const [command, first, second] = positionals;
  if (command === undefined || values.help) {
    deps.out(USAGE);
    return;
  }

  const accounts = await callFinance(
    deps,
    z.array(AccountSchema),
    "accounts.all",
  );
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
      const updated = await callFinance(
        deps,
        AccountSchema,
        "accounts.setStatus",
        {
          id: target().id,
          status: required(second, "<status>"),
          reason: required(values.reason, "--reason"),
        },
      );
      print(updated, [describeAccount(updated)]);
      return;
    }
    case "balance": {
      const account = target();
      const updated = await callFinance(
        deps,
        AccountSchema,
        "accounts.setBalance",
        {
          id: account.id,
          balance: signedBalance(account, required(second, "<dollars>"), {
            isCredit: values.credit,
          }),
          date: values.date ?? new Date().toLocaleDateString("en-CA"),
        },
      );
      print(updated, [describeAccount(updated)]);
      return;
    }
    case "merge": {
      const into = findAccount(accounts, required(second, "<into>"));
      const merged = await callFinance(deps, MergeSchema, "accounts.merge", {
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
  try {
    await runAccountCommand(args, {
      baseUrl: defaultUrl,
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
