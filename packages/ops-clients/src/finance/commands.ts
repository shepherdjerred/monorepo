import type {
  FinanceAccount,
  FinanceClient,
  TransactionFilter,
} from "./client.ts";

/** One result, as text for a person and as data for `--json`. */
export type FinanceOutput = { readonly text: string; readonly json: unknown };

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const money = (amount: number): string => dollars.format(amount);

const asOf = (account: FinanceAccount): string =>
  account.asOf === null ? "no date" : `as of ${account.asOf}`;

/** No balance was ever recorded, or Finance expected a newer one by now. */
const isStale = (account: FinanceAccount): boolean =>
  account.isOld || account.origin === "unknown";

export async function summary(client: FinanceClient): Promise<FinanceOutput> {
  const [ledger, toReview] = await Promise.all([
    client.accounts(),
    client.reviewCount(),
  ]);
  const counted = ledger.groups.flatMap((group) => group.accounts);
  const stale = counted.filter((account) => isStale(account));
  const unsettled = ledger.uncounted.filter((account) => account.isNew);
  const json = {
    source: client.baseUrl,
    asOfDate: ledger.today,
    netWorth: ledger.netWorth,
    assets: ledger.owned,
    debt: ledger.owed,
    accountCount: counted.length,
    oldBalances: stale.map(({ name, asOf: date }) => ({ name, asOf: date })),
    newAccountsNotCounted: unsettled.map((account) => account.name),
    transactionsToReview: toReview,
  };
  const lines = [
    `Net worth ${money(json.netWorth)} as of ${json.asOfDate}`,
    `Assets ${money(json.assets)}, debt ${money(json.debt)}`,
    `${String(json.accountCount)} accounts, ${String(toReview)} transactions to review`,
  ];
  if (stale.length > 0) {
    lines.push(
      `Old balances: ${stale.map((account) => `${account.name} (${asOf(account)})`).join(", ")}`,
    );
  }
  if (unsettled.length > 0) {
    lines.push(
      `New and not counted yet: ${json.newAccountsNotCounted.join(", ")}`,
    );
  }
  return { json, text: lines.join("\n") };
}

export async function accounts(client: FinanceClient): Promise<FinanceOutput> {
  const ledger = await client.accounts();
  const rows = ledger.groups.flatMap((group) =>
    group.accounts.map((account) => ({ group: group.id, ...account })),
  );
  return {
    json: {
      source: client.baseUrl,
      asOfDate: ledger.today,
      netWorth: ledger.netWorth,
      accounts: rows,
      notCounted: ledger.uncounted,
    },
    text: [
      ...rows.map(
        (row) =>
          `${row.id}  ${row.group}  ${row.name}  ${money(row.balance)}  ${row.origin}, ${asOf(row)}${isStale(row) ? " (old)" : ""}`,
      ),
      ...ledger.uncounted.map(
        (row) =>
          `${row.id}  not counted (${row.status})  ${row.name}  ${money(row.balance)}`,
      ),
    ].join("\n"),
  };
}

export async function transactions(
  client: FinanceClient,
  filter: TransactionFilter,
): Promise<FinanceOutput> {
  const { total, transactions: rows } = await client.transactions(filter);
  const lines = rows.map(
    (row) =>
      `${row.date}  ${money(row.amount)}  ${row.merchant}  ${row.category ?? "not filed"}  ${row.account}${row.pending ? "  pending" : ""}`,
  );
  // A sum over a shortened list would be wrong, so say when it is one.
  if (rows.length < total) {
    lines.push(
      `Showing the newest ${String(rows.length)} of ${String(total)} matches.`,
    );
  }
  return {
    json: { source: client.baseUrl, total, transactions: rows },
    text: lines.length === 0 ? "No matching transactions." : lines.join("\n"),
  };
}

export async function cashFlow(
  client: FinanceClient,
  requested: string | undefined,
): Promise<FinanceOutput> {
  const current = await client.currentMonth();
  const flow = await client.month(requested ?? current);
  const partial = flow.month === current;
  return {
    json: { source: client.baseUrl, partial, ...flow },
    text: [
      `${flow.month}${partial ? " so far" : ""}: income ${money(flow.income)}, share sales ${money(flow.equitySale)}, spending ${money(flow.spending)}, kept ${money(flow.kept)}`,
      `Of what was kept: debt paid ${money(flow.debtPaid)}, invested ${money(flow.invested)}`,
      ...flow.categories.map(
        (row) => `  ${money(row.amount)}  ${row.name} (${String(row.count)})`,
      ),
    ].join("\n"),
  };
}
