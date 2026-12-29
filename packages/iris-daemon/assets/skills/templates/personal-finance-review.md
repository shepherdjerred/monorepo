---
name: personal-finance-review
description: Procedural guide for analyzing daily Monarch Money CSV exports on jobs.
version: 2.0.0
platforms: [macos]
---

# Personal finance review (Monarch CSV exports)

## When to Use

Jerred asks about net worth, spending trends, credit card balances, cash flow, or budget projections.

Read-only analysis of personal finances. Data is sensitive: summarize cleanly in compact tables rather than dumping raw transaction rows. Ask before exporting or writing files.

## Data

- Fetch the latest snapshot first:

  ```bash
  monarch status
  monarch download --out ~/.iris/workspace/monarch
  ```

  `monarch download` verifies SHA-256 checksums and writes `transactions.csv`, `account-balances.csv`, and `manifest.json` into `~/.iris/workspace/monarch` (unchanged files are skipped automatically). For an older date, run `monarch ls`, then `monarch download --snapshot YYYY-MM-DD --out ~/.iris/workspace/monarch`. For streaming directly into scripts, `monarch cat transactions` / `monarch cat balances` also work.

- Always state the `Exported at` timestamp from `monarch status` as the as-of date. If it is more than 2 days old, warn Jerred that the Monarch session likely needs refreshing.
- Fallback only if the CLI fails (quote its error): manual exports in `~/Downloads/Transactions_*.csv` and `Balances_*.csv` (newest timestamp wins).
- `account-balances.csv`: `Date, Balance, Account` (liabilities negative).
- `transactions.csv`: `Date, Merchant, Category, Account, Original Statement, Notes, Amount, Tags, Owner, Reviewed..., Pending, Id` (spend negative).

## Analysis Procedure (prefer `python` / `duckdb` over bash)

1. **Latest balances + staleness check**: latest balance and last-update date per account; flag accounts whose last date is weeks behind the export (often closed/stale accounts carrying an old balance forward).
2. **Net worth checkpoints**: 1y ago, 6mo, 3mo, 1mo, now — explain big moves by per-account deltas before calling it progress.
3. **Monthly cash flow**: income vs spending, excluding `Transfer`, `Credit Card Payment`, `Balance Adjustments`, `Buy`, and `Sell`. Track debt payments separately, and watch for rent/housing transfers that may be categorized as `Transfer`.
4. **Category trends & outliers**: show month-by-month figures and itemize lumpy one-off purchases >= $300 (check the `Notes` column for itemized receipt info). Present both the recurring baseline and one-offs separately.
5. **Verify user estimates against data**: when Jerred states what something costs, check actual transactions and report the true cadence/amount plainly.
6. **Credit cards**: total balance, 3-month trend, and interest/fees (`Category == 'Financial Fees'`).
7. **Presentation**: lead with a short verdict line, then compact tables (`item | was | now`), highlighting what's healthy, what needs attention, and one concrete next step.

## Common Pitfalls

- Closed accounts left unarchived carry their last balance forward and distort net worth; cross-check against payoff transactions and show a corrected net worth alongside raw Monarch totals.
- Manually tracked assets (such as vehicles) should be netted against their corresponding loans.
- Payment apps funded by a linked card (e.g. Venmo Card + Venmo Balance) can produce duplicate rows; deduplicate before summing.
- Equity vest deposits/sales may be miscategorized as Dividends/Interest; distinguish recurring paycheck months from vest months.
