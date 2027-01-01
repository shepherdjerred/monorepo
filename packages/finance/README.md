# Finance (`@shepherdjerred/finance`)

First-party web service (bun runtime).

- **Tailnet host:** `finance.tailnet-1a49.ts.net`
- **Port:** `7495` (smoke: `17495`)
- **Database:** postgres

## Verification

```bash
bunx turbo run typecheck lint --filter=@shepherdjerred/finance
cd packages/finance
bun run test
bun run test:browser # the app in Chromium, against a made-up API
```

The service needs `DATABASE_URL` and does not start without it. There is no demo
data: tests use an in-memory database (`src/server/testing`).

## Pages

| Address            | What it is for                                                        |
| ------------------ | --------------------------------------------------------------------- |
| `/`                | Net worth today, what changed it this month, what was kept and spent  |
| `/month/2030-04`   | The same for any month with history                                   |
| `/review`          | Is anything surprising? Transactions waiting for a person             |
| `/review?view=new` | Everything new since the last look, also what was filed automatically |
| `/trends`          | Net worth, income, spending, categories and credit scores over years  |
| `/investments`     | Holdings, portfolio performance, equity awards and sale scenarios     |
| `/accounts`        | Balances, card limits, credit scores, and connections that need a fix |
| `/benefits`        | Account costs, benefit periods, purchases and posted reimbursements   |
| `/bills`           | Regular payments still to come and already paid this month            |
| `/transactions`    | Search and filters over everything, including hidden transactions     |
| `/rules`           | Rules and hints                                                       |

A transaction, an account or one figure of a month opens as a sheet whose id is
in the address (`?tx=`, `?account=`, `?figure=`, `?score=`), so back closes it.

## Endpoints

- `GET /healthz` — liveness probe
- `GET /readyz` — readiness probe
- `GET /metrics` — Prometheus metrics

## How figures are counted

Net worth uses `netWorthSeries`. Cash flow uses `classifyFlow` with brokerage
sales checked against the employee stock plan. Month and Trends default to
including net employee share sales in spendable income. Their shared switch
remembers your choice on this device. A transfer of the proceeds is counted
only as a move. The net worth bridge continues to use actual balance changes.

Trends and Bills assign Venmo or Zelle rent paid on or after the 25th to the
following month. The ledger and monthly cash reconciliation keep posting dates.
A payment is recognized automatically only when a single previous rent payment
matches its account, payee and amount. Food Delivery and AI appear separately
from restaurants and software. AI charges use bank descriptions and linked
receipt subjects to distinguish subscriptions and usage.

| Account status | Net worth now | Net worth history           | Cash flow |
| -------------- | ------------- | --------------------------- | --------- |
| `active`       | Yes           | Last known balance carries  | Yes       |
| `closed`       | No            | Only the months it reported | Yes       |
| `excluded`     | No            | No                          | No        |

- Balances are signed. Money owed on a card or loan is below zero; above zero on
  one means the bank owes you, and counts as owned.
- Loan payments are debt paydown and share sales are their own line; neither is
  spending or ordinary income. Moves inside a retirement account are not cash
  flow.
- Split items count in their own categories; the parent row does not count.
- A name like "Class A" makes a deposit a share sale only outside cards, and only
  when its category is Uncategorized, Sell or Interest. Any other category wins.
- A transaction's `flowOverride` wins over its category.
- A hidden transaction, and the items of one, count nowhere.
- Months follow Pacific time.

## How a month is explained

`buildBridge` (`src/engine/bridge.ts`) turns one month's change in net worth
into steps. The two ends come from the net worth series, and the steps always
add up to the difference, to the cent.

| Step                   | Where it comes from                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| Pay, Spending          | The month's transactions                                                                                        |
| RSU sale (solid)       | Money from shares that were in no counted account, so it is new to net worth                                    |
| Investments            | The change in investment balances, less money moved in, plus counted shares sold                                |
| Property and cars      | A new value, usually typed in by hand                                                                           |
| New or closed accounts | An account's first or last balance, which is neither a gain nor a loss                                          |
| Other changes          | What is left: balances that moved without matching transactions, loan interest, transfers seen on one side only |

Selling shares that already counted moves money from investments to cash and
changes nothing, so it is not a step. The page draws it hollow. Selling shares
that did not count adds to net worth, and is a solid step. `placeSales`
(`src/engine/share-sales.ts`) decides this for each sale:

- The shares counted if an investment account that was in net worth when the
  month began fell because of the sale. Finance compares the last balance at
  least 5 days before it with the first at least 2 days after it, and takes out
  pay, spending, transfers and other sales. What is left must be closer to zero
  with the sale than without it, so the fall must be more than half the sale.
- If the brokerage reports the same money leaving, only that account is tried.
- Otherwise they did not count. This covers an account that is missing, arrived
  during the month or is out of date, and shares that vest and sell at once.

With only month-end balances, a large market move can hide a fall, or look like
one.

A month with no balance before it has no bridge. The page says so.

## Which months are complete

History arrived account by account, so early months hold only a few accounts and
look cheap. `ledgerCoverage` (`src/engine/coverage.ts`) calls the ledger complete
from the first month in which more than half of all accounts that ever earned or
spent had started by the 7th. Trends shades the months before it and leaves them
out of averages, rates and year comparisons. A month with nothing recorded is a
gap, not zero. Two years are compared only over months that both have in full.

## What counts as unusual

`findSurprises` (`src/engine/surprise.ts`) compares a transaction with everything
before it, the worst first:

| Surprise        | When                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------- |
| Possible repeat | Same account, merchant and amount within three days, unless that is a habit there           |
| Price went up   | A regular charge that arrives on schedule and costs more                                    |
| Much larger     | At least twice the usual amount and $20 more, after four visits, unless 1 in 20 is as large |
| First time      | A new merchant, once the ledger is 90 days old                                              |

Moves between accounts are only checked for repeats.

- Review and its badge show exceptions posted over the last 30 Pacific days
  plus manual flags. Review history searches all unfinished entries.
- Daily grooming files routine exact matches after rechecking them under lock.
  The spending pass also corrects historical merchant matches and records the
  latest batch in the audit log. Use **Undo corrections** in Review to revert
  that batch. Rows with newer decisions are preserved.
- "This looks wrong" sets `flagged_at`. The transaction stays in Review, out of
  bulk accepting and grooming, until a person settles it.
- "I have seen these" stores the moment in `audit_events` as `review_seen`, with
  the rows from the last few minutes before it. A sync that was still being saved
  then can add rows dated earlier, and those still show.

## Benefits and account costs

Open an account to check its published price, latest charge and estimated renewal.
Use **Product settings** to correct the product, start date, anniversary or waiver.
A waived fee changes the projection. An actual charge stays in the report until
you exclude it or the issuer posts a refund.

Hide irrelevant benefits or confirm setup without supplying a date. The
visibility control restores hidden benefits and accounts with no known perks.
Setup alone never creates a usage or reimbursement record.

**Benefits** groups allowances by account. Choose a year, or select one account
and its membership year when the anniversary is known. The cash comparison uses
the posting dates of credits and fees. A late reimbursement can count toward an
earlier allowance. Purchases, manual uses, rewards, interest and unused allowances
do not increase the statement credit total.

Open a benefit to check its terms, record enrollment, see why a transaction
matched, link a purchase and credit, or record a use without a transaction.
Saved changes can be undone. Finance recomputes matches from posted ledger rows
and linked receipt subjects on read. Hidden transactions, split children and
excluded accounts are omitted. The versioned rules live in `src/engine/benefits`.
Private settings and decisions live in `BenefitProfile` and changes are audited.
They never change categorization, balances, cash flow or issuer enrollment.

## Card limits

A limit a source sends is stored as `reported`. No source sends one today, so a
limit is typed in on the card's sheet and stored as `manual` with its date. A
reported limit replaces a typed one unless it is from an earlier day.

SimpleFIN sends an available balance but does not say whether it means credit
left, so it never becomes a limit by itself. The card's sheet shows it and offers
the limit it would imply for a person to confirm. A card the bank owes money on
is 0% used, and its credit does not lower what other cards owe. Totals and percent used cover
only cards with a known limit, and the page says how many that is.

## Credit scores

`credit_scores` keeps every reading: bureau, model, score, date, where it was
read and whether a person or something automatic added it. Models use different
scales, so a change is only worked out within one bureau and model. The known
models accept 300 to 850; any other accepts 250 to 900, which industry versions
of FICO use.

`store.credit.record(origin, scores)` (`src/server/credit/scores.ts`) is the one
way in. Nothing adds scores automatically today. The Accounts page suggests new ones when a
bureau's newest score is more than 35 days old.

## How bills are found

Bills looks back 13 months for regular payments and 25 for annual renewals.
It separates simultaneous subscriptions by price or billing day and excludes
metered API usage. Membership and card fees come from Benefits. Split rent
payments are grouped by month. Possible recurring expenses need confirmation
before they enter expected totals. Add, edit or stop a schedule in Bills.
The `recurring_series` table keeps these choices across syncs.

## Investments and awards

SnapTrade and SimpleFIN supply dated USD positions where available. An omitted
snapshot retains the last known positions. An explicit empty snapshot clears
sold positions. Prices and cost basis may be unavailable. Net worth always
uses account balances so holdings and unvested awards never add a second value.

The performance chart compares the opening balance plus net external flows
with the account value. Contributions paired with same-day purchases count
once. Rollovers and withdrawals affect the comparison line. Monthly returns
use valuations on the flow dates or a Modified Dietz estimate. Gaps in coverage
start a new comparison.

Import Schwab Equity Details XLSX and transaction CSV files in the Equity
folder. The newest dated workbook supplies the schedule. Overlapping CSVs
count each award and release date once. The calculator uses the latest Yahoo
end-of-day quote or displays the dated workbook estimate when unavailable.
It models full sale of remaining shares at a chosen price with editable fees
and withholding. Changing assumptions never places an order.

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
same amount reaching a card within five days and marks both as transfers. Ten
days are allowed when nobody has sorted the bank's row and neither row could pair
with any other.

When a source moves a split purchase to another day, its items move too. When it
changes the amount and the items no longer add up, the whole purchase counts
again and waits in Review, with the old items in its note
(`src/server/split-items.ts`). An update never replaces a category somebody has
filed or approved, even after they flag the purchase. Grooming and bulk accepting leave it alone.

## Where balances come from

| Source     | Reaches                                       | How           |
| ---------- | --------------------------------------------- | ------------- |
| SimpleFIN  | Banks, cards and loans                        | Daily pull    |
| SnapTrade  | 401(k), brokerages and the Robinhood card     | Daily pull    |
| WalletFeed | Apple Card, Apple Savings (transactions only) | Signed pushes |

- Each institution has one `sync_connections` row. The Accounts page, the health
  endpoint and the `finance_source_status` metric all read `sourceHealth`
  (`src/server/ledger/source-health.ts`): connected, stale, needs login, failing
  or not configured. The page calls these Connected, Late, Signed out, Not
  working and Not set up.
- A balance is dated by when the source read it, not when Finance asked, because
  a disconnected brokerage keeps returning its last balance. A sync never puts an
  older balance over a newer one, typed or not; a newer one replaces it. Between a
  typed and a synced balance for one day, the later moment wins.
- When a login breaks, use the reconnect option at SimpleFIN or SnapTrade. A new
  connection gets new account IDs.
- Apple sends no balance. Finance adds later transactions to the last known one;
  set a new known balance on the account's sheet, or with
  `toolkit finance account balance`.
- An account a source reports for the first time is stored but not counted. Merge
  it into the account that has its history, or set it active.

## Correcting an account

```bash
toolkit finance account list
toolkit finance account status "<account>" excluded --reason "Duplicate"
toolkit finance account balance --date 2030-01-31 -- "<account>" 1234.56
toolkit finance account merge "<stray account>" "<real account>"
```

On a card or loan, give the amount owed as a plain number, or add `--credit` when
the bank owes you. The sheet asks "Who owes it" instead.

An account's sheet can also close it or leave it out, with a reason, and count it
again later. Counting it again brings back every figure. A merged account cannot
be counted from its sheet, because its transactions are in the other account.

Every correction is recorded in `audit_events`.

## How transactions are groomed

The daily Temporal run calls `POST /internal/enrichment/daily` until nothing is
left. Each call (`src/server/grooming`) reads the whole review queue, decides
what it can, asks the model about at most 25 rows and saves.

Only one of these runs at a time, held by a PostgreSQL advisory lock; another
call returns at once with `alreadyRunning`. A batch sends nothing new to the model
after 2 minutes and ends its calls after 3.5, because the worker waits 290
seconds for an answer.

1. Rules, then what a person filed for the same merchant before. Finance's own
   approvals never count as history.
2. Receipts and statements found in email. They add a note and items. An email
   counts only when its one sender address is at the vendor's own domain, and
   Mailbox leaves out mail that failed DMARC. A receipt explains one transaction:
   once that row leaves the queue, no other row may use it.
3. The model, for everything else.

- A decision is filed without review at 0.90 confidence or more. Below that the
  best guess and its reason stay in `externalRefs.grooming`. The row's category,
  name and items do not change, so a guess moves no figure.
- A row the model failed on rests for 12 hours, and later goes behind the rows
  that never failed, so a few bad rows cannot hold up the queue.
- A change between income, spending, debt payments, investments and transfers is
  only ever a suggestion, also when one of your rules asks for it. The items of a receipt follow the same rule. Only a
  lender's statement may split a payment into debt and interest.
- The model is not asked again about a row until its receipt, notes, the hints
  or the category list change.
- A person's note is kept. A row that changed in any way while the model was
  answering is left for the next run. Flagged and split rows are never groomed.

Hints are plain sentences for the model, or `pattern => Category` lines that act
as rules. Emails are kept in `finance_email_refs`.

Every writer that decides from a row's state locks the row first and reads it
again (`src/server/row-lock.ts`), so two of them cannot overwrite each other.
They all lock in one order, accounts before purchases and each by id, so they
cannot block each other either.

The page offers an undo for up to a minute. It restores only rows that are still
as the edit left them; anything a person or a sync changed since stays. The server keeps the last 100 changes
in memory, so a restart forgets them. Unhiding, and choosing a category again,
do not depend on that and always work.

## Unused tables

Finance has no budgets. `budget_allocations` and the
`flex_bucket`, `is_rollover` and `rollover_start_month` columns of `categories`
are left in the database but nothing reads or writes them.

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

| Folder                          | What it adds                                          |
| ------------------------------- | ----------------------------------------------------- |
| `Payroll`                       | Gross to net for each paycheck, and `payslips`        |
| `Equity`                        | Grant schedules, releases and shares withheld for tax |
| `Schwab`                        | The sale and cost basis behind a cash transfer        |
| `Venmo`                         | Who was paid and what for                             |
| `USAA`                          | Auto and renters shares of one draft                  |
| `Costco`                        | Items on a receipt                                    |
| `Audi`, `PenFed`, `Edfinancial` | Principal and interest in a loan payment              |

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
  sees only the merchant and its bank description, without card or account
  digits. Transfers, checks, pay and payments to people are never searched.
- A failed call gives no category. `summary()` lists each failure and its kind.
- The run stops at the limits in `llmCategorizerLimits` (`src/config.ts`), when
  a gateway budget is spent, or after three gateway failures in a row. The daily
  run tells each batch what the earlier ones used, so the call and cost limits
  hold for the whole run.
- The pipeline, not the model, blocks changes between income, expense and
  transfer, and decides what to approve.
