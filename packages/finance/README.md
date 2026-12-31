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
row. `externalRefs.sources` keeps every source's id.

After each sync, `markCardPayments` pairs money leaving a bank account with the
same amount reaching a card within five days and marks both as transfers.

## Correcting an account

```bash
toolkit finance account list
toolkit finance account status "<account>" excluded --reason "Duplicate"
toolkit finance account balance --date 2030-01-31 -- "<account>" 1234.56
toolkit finance account merge "<stray account>" "<real account>"
```

Every correction is recorded in `audit_events`.
