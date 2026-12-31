# Finance (`@shepherdjerred/finance`)

First-party web service (bun runtime).

- **Tailnet host:** `finance.tailnet-1a49.ts.net`
- **Port:** `7495` (smoke: `17495`)
- **Database:** postgres

## Verification

```bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/finance
```

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics

## How figures are counted

Every net worth figure comes from `netWorthSeries` (`src/engine/net-worth.ts`),
and every cash flow figure from `classifyFlow` (`src/engine/flows.ts`), so two
pages cannot disagree.

| Account status | Net worth now | Net worth history           | Cash flow |
| -------------- | ------------- | --------------------------- | --------- |
| `active`       | Yes           | Last known balance carries  | Yes       |
| `closed`       | No            | Only the months it reported | Yes       |
| `excluded`     | No            | No                          | No        |

- Loan payments are debt paydown and share sales are their own line; neither is
  spending or ordinary income. Moves inside a retirement account are not cash
  flow.
- Split items count in their own categories; the parent row does not count.
- A transaction's `flowOverride` wins over its category.
- Months follow Pacific time.

## How rows are matched

`ingestTransaction` (`src/server/ledger/ingest.ts`) is the only way a source
adds a transaction. It finds the row by the source's own id, then by account,
amount and a date within three days, so a purchase two sources report is one
row. `externalRefs.sources` keeps every source's id. Two exceptions:

- A purchase can post days after it was made, so either date may match, and a
  statement line with an order number matches on any nearby date.
- Imported history holds some charges item by item. When those rows add up to
  the charge the bank reports, they are that charge.

After each sync, `markCardPayments` pairs money leaving a bank account with the
same amount reaching a card within five days and marks both as transfers.

## Where balances come from

| Source     | Reaches                                       | How           |
| ---------- | --------------------------------------------- | ------------- |
| SimpleFIN  | Banks, cards and loans                        | Daily pull    |
| SnapTrade  | 401(k), brokerages and the Robinhood card     | Daily pull    |
| WalletFeed | Apple Card, Apple Savings (transactions only) | Signed pushes |

- Each institution has one `sync_connections` row. The Sources page, the health
  endpoint and the `finance_source_status` metric all read `sourceHealth`
  (`src/server/ledger/source-health.ts`): connected, stale, needs login, failing
  or not configured.
- A balance is dated by when the source read it, not when Finance asked, because
  a disconnected brokerage keeps returning its last balance.
- When a login breaks, use the reconnect option at SimpleFIN or SnapTrade. A new
  connection gets new account IDs.
- Apple sends no balance. Finance adds later transactions to the last known one;
  set a new known balance with `toolkit finance account balance`.
- An account a source reports for the first time is stored but not counted. Merge
  it into the account that has its history, or set it active.

## Correcting an account

```bash
toolkit finance account list
toolkit finance account status "<account>" excluded --reason "Duplicate"
toolkit finance account balance --date 2030-01-31 -- "<account>" 1234.56
toolkit finance account merge "<stray account>" "<real account>"
```

Every correction is recorded in `audit_events`.

## How transactions are groomed

The daily Temporal run calls `POST /internal/enrichment/daily` until nothing is
left. Each call (`src/server/grooming`) reads the whole review queue, decides
what it can, asks the model about at most 25 rows and saves.

1. Rules, then what a person filed for the same merchant before. Finance's own
   approvals never count as history.
2. Receipts and statements found in email. They add a note and items.
3. The model, for everything else.

- A decision is filed without review at 0.90 confidence or more. Below that the
  best guess is shown with its reason in `externalRefs.grooming`.
- A change between income, expense and transfer is only ever a suggestion.
- The model is not asked again about a row until its receipt, notes, the hints
  or the category list change.
- A person's note, and a row reviewed while the model was answering, are kept.

Hints are plain sentences for the model, or `pattern => Category` lines that act
as rules. Emails are kept in `finance_email_refs`.

## Importing documents

```bash
toolkit finance import-docs --dry-run
toolkit finance import-docs
```

Payslips, statements and receipts saved on this Mac explain charges a bank line
cannot: what a paycheck withheld, what a loan payment paid off, what a Costco
run bought. The toolkit reads the text out of each file; `documents.import`
parses it and keeps only the parsed records, in `archived_documents`. Names,
addresses and full account numbers are not stored.

| Folder                          | What it adds                                   |
| ------------------------------- | ---------------------------------------------- |
| `Payroll`                       | Gross to net for each paycheck, and `payslips` |
| `Equity`                        | Shares released and withheld for tax           |
| `Schwab`                        | The sale and cost basis behind a cash transfer |
| `Venmo`                         | Who was paid and what for                      |
| `USAA`                          | Auto and renters shares of one draft           |
| `Costco`                        | Items on a receipt                             |
| `Audi`, `PenFed`, `Edfinancial` | Principal and interest in a loan payment       |

- A document must agree with its own printed totals. One that does not, or that
  has a new layout, fails with a reason and stores nothing.
- Importing a file again replaces its records, so rerun the command after a
  parser changes.
- `collectDocumentEvidence` (`src/documents/collect.ts`) matches the records to
  transactions, with the same matchers that receipts from email use.

## How the model sorts transactions

Rules and merchant history come first. `createLlmCategorizerRun`
(`src/enrichment/llm`) handles what is left, through the LLM gateway:

- One cheap call sorts each transaction. An unsure or large result, or an
  untyped transaction that would become a transfer or income, gets a second
  call on a stronger model. An unsure one also gets a web search first, which
  sees only the merchant and its bank description.
- A failed call gives no category. `summary()` lists each failure and its kind.
- The run stops at the limits in `llmCategorizerLimits` (`src/config.ts`), when
  a gateway budget is spent, or after three failures in a row.
- The pipeline, not the model, blocks changes between income, expense and
  transfer, and decides what to approve.
