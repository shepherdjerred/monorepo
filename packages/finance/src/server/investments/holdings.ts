import type {
  NormalizedAccount,
  NormalizedHolding,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import { ledgerDay } from "@shepherdjerred/finance/server/ledger/date.ts";
import { mergeRefs } from "@shepherdjerred/finance/server/ledger/source-refs.ts";
import { asJsonRecord } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type { HoldingRow } from "./delegates.ts";

export function positionsAsOf(refs: unknown) {
  const value = asJsonRecord(refs)["positionsAsOf"];
  return typeof value === "string" ? new Date(value) : null;
}

/** Coalesce multiple lots of a security. Missing basis in one lot invalidates the sum. */
function groupLots(rows: readonly NormalizedHolding[]) {
  const grouped = new Map<string, NormalizedHolding>();
  for (const row of rows) {
    const key = row.security.symbol;
    const prior = grouped.get(key);
    grouped.set(
      key,
      prior === undefined
        ? row
        : {
            ...row,
            quantity: prior.quantity + row.quantity,
            marketValueCents: prior.marketValueCents + row.marketValueCents,
            costBasisCents:
              prior.costBasisCents === undefined ||
              row.costBasisCents === undefined
                ? undefined
                : prior.costBasisCents + row.costBasisCents,
          },
    );
  }
  return [...grouped.values()].toSorted((a, b) =>
    a.security.symbol.localeCompare(b.security.symbol),
  );
}

async function savePrices(
  tx: FinancePrismaTx,
  accountId: string,
  asOfDate: Date,
  positions: readonly NormalizedHolding[],
) {
  const rows: HoldingRow[] = [];
  // The ledger reports USD and cannot value foreign holdings until FX is supplied.
  for (const item of groupLots(
    positions.filter((p) => p.security.currency === "USD"),
  )) {
    const { symbol: ticker, name, assetClass, currency } = item.security;
    const sec = await tx.security.upsert({
      where: { ticker },
      create: { ticker, name, assetClass, currency },
      update: {},
    });
    if (sec.currency !== currency) continue;
    const securityId = sec.id;
    const price = {
      priceCents: BigInt(item.marketPriceCents),
      source: item.adapterKey,
    };
    await tx.securityPrice.upsert({
      where: { securityId_asOfDate: { securityId, asOfDate } },
      create: { securityId, asOfDate, ...price },
      update: price,
    });
    rows.push({
      accountId,
      securityId,
      asOfDate,
      quantity: item.quantity,
      marketValueCents: BigInt(item.marketValueCents),
      costBasisCents:
        item.costBasisCents === undefined ? null : BigInt(item.costBasisCents),
    });
  }
  return rows;
}

/** Runs inside the account lock. An empty snapshot clears sold holdings. Missing
 * coverage or a stale replay never replaces a newer reading. */
export async function saveHoldings(
  tx: FinancePrismaTx,
  accountId: string,
  account: NormalizedAccount,
  positions: readonly NormalizedHolding[],
) {
  const raw = account.metadata?.["positionsAsOf"] ?? positions[0]?.asOf;
  if (raw === undefined) return;
  const reading = new Date(raw);
  const asOfDate = ledgerDay(reading);
  const owner = await tx.account.findFirst({ where: { id: accountId } });
  if (owner === null) throw new Error("Missing investment account");
  if (owner.type !== "investment" && owner.type !== "retirement") return;
  const prior = positionsAsOf(owner.externalRefs);
  if (
    prior !== null &&
    positions.length === 0 &&
    account.metadata?.["connectionStatus"] === "disabled"
  )
    return;
  if (prior !== null && prior > reading) return;
  const rows = await savePrices(tx, accountId, asOfDate, positions);
  await tx.holding.deleteMany({ where: { accountId, asOfDate } });
  if (rows.length > 0) await tx.holding.createMany({ data: rows });
  await tx.account.update({
    where: { id: accountId },
    data: {
      externalRefs: mergeRefs(owner.externalRefs, {
        positionsAsOf: reading.toISOString(),
      }),
    },
  });
}
