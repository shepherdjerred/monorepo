import { z } from "zod";
import {
  parseDecimalDollarsToCents,
  type NormalizedAccount,
  type NormalizedHolding,
} from "@shepherdjerred/finance/connectors/ports/types.ts";

// Bridge's optional holdings extension supplies total value and total basis.
// purchase_price is historical, so derive today's unit price from market value.
const DecimalText = z
  .string()
  .trim()
  .regex(/^-?\d+(?:\.\d+)?$/u);
const Position = z.object({
  symbol: z.string().trim().min(1),
  description: z.string().nullish(),
  currency: z.string().length(3).nullish(),
  market_value: DecimalText,
  shares: DecimalText.transform(Number).pipe(z.number().refine((n) => n !== 0)),
  cost_basis: DecimalText.nullish(),
});

export function simpleFinPositions(
  account: NormalizedAccount,
  raw: unknown[],
  warnings: string[],
): NormalizedHolding[] {
  return raw.flatMap((row) => {
    const parsed = Position.safeParse(row);
    if (!parsed.success) {
      warnings.push(
        "SimpleFIN position missing a symbol, value or usable quantity",
      );
      return [];
    }
    const item = parsed.data;
    const money = (amount: string, field: string) =>
      parseDecimalDollarsToCents(amount, {
        adapterKey: account.adapterKey,
        endpoint: "/accounts",
        field,
      });
    const value = money(item.market_value, "market_value");
    return [
      {
        accountExternalId: account.externalId,
        security: {
          symbol: item.symbol.toUpperCase(),
          name:
            item.description?.trim() === ""
              ? item.symbol
              : (item.description?.trim() ?? item.symbol),
          currency: (item.currency ?? account.currency).toUpperCase(),
          assetClass: "other" as const,
        },
        quantity: item.shares,
        ...(item.cost_basis == null
          ? {}
          : { costBasisCents: money(item.cost_basis, "cost_basis") }),
        marketValueCents: value,
        marketPriceCents: Math.round(value / item.shares),
        asOf: account.balance.asOf,
        adapterKey: account.adapterKey,
      },
    ];
  });
}
