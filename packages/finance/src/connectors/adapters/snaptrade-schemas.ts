import { z } from "zod";
import type { AssetClass } from "@shepherdjerred/finance/connectors/ports/types.ts";

/** SnapTrade sends both `2024-06-28 18:42:46.561408+00:00` and RFC 3339. */
const TimestampSchema = z
  .string()
  .refine(
    (value) =>
      /(?:Z|[+-]\d{2}:?\d{2})$/u.test(value) &&
      !Number.isNaN(Date.parse(value)),
    "Expected a timestamp with a UTC offset",
  )
  .transform((value) => new Date(value).toISOString());

const DecimalSchema = z
  .string()
  .regex(/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu, "Expected a decimal string");

const CurrencySchema = z.string().min(3);

export const ConnectionSchema = z.object({
  id: z.string().min(1),
  brokerage: z.object({ name: z.string().min(1) }),
  disabled: z.boolean(),
  disabled_date: TimestampSchema.nullish(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/**
 * `stock_plan` is deliberately absent: its `net_value` includes unvested
 * awards, so it must fail loudly instead of inflating net worth.
 */
export const AccountSchema = z.object({
  kind: z.enum([
    "investment",
    "deposit",
    "line_of_credit",
    "annuity",
    "mortgage",
  ]),
  id: z.string().min(1),
  connection_id: z.string().min(1),
  display_name: z.string().nullish(),
  masked_account_number: z.string(),
  raw_type: z.string().nullish(),
  is_paper: z.boolean().optional(),
  sync_status: z.object({ balances: TimestampSchema.nullish() }),
  net_value: z
    .object({ amount: z.number().nullable(), currency: z.string().nullable() })
    .nullish(),
});
export type RawAccount = z.infer<typeof AccountSchema>;

const DataFreshnessSchema = z.object({ as_of: TimestampSchema });

export const BalancesSchema = z.object({
  net_value: z
    .object({ amount: DecimalSchema, currency: CurrencySchema })
    .nullable(),
  data_freshness: DataFreshnessSchema,
});

export const SECURITY_ASSET_CLASSES = {
  stock: "equity",
  preferred_stock: "equity",
  adr: "equity",
  etf: "etf",
  mutualfund: "mutual_fund",
  crypto: "crypto",
  bond: "bond",
  cef: "other",
  tokenized_asset: "other",
  other: "other",
} as const satisfies Record<string, AssetClass>;

const InstrumentSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum([
      "stock",
      "preferred_stock",
      "adr",
      "etf",
      "mutualfund",
      "crypto",
      "bond",
      "cef",
      "tokenized_asset",
      "other",
    ]),
    symbol: z.string().min(1),
    description: z.string().nullish(),
    currency: CurrencySchema.nullish(),
  }),
  z.object({
    kind: z.literal("option"),
    symbol: z.string().min(1),
    description: z.string().nullish(),
    multiplier: DecimalSchema,
  }),
  z.object({ kind: z.literal("cash"), code: CurrencySchema }),
  // Units times price is notional exposure (derivatives) or includes unvested
  // awards for these, not a value the account owns.
  z.object({
    kind: z.enum([
      "future",
      "future_option",
      "cfd",
      "index",
      "restricted_stock_unit",
      "employee_stock_option",
      "stock_appreciation_right",
      "restricted_stock_award",
      "performance_award",
      "equity_award",
    ]),
  }),
]);

const PositionSchema = z.object({
  instrument: InstrumentSchema,
  units: DecimalSchema.nullish(),
  price: DecimalSchema.nullish(),
  cost_basis: DecimalSchema.nullish(),
  currency: CurrencySchema.nullish(),
});

export type Position = z.infer<typeof PositionSchema>;

export const PositionsSchema = z.object({
  results: z.array(PositionSchema),
  data_freshness: DataFreshnessSchema,
});

const ActivitySchema = z.object({
  id: z.string().min(1),
  external_reference_id: z.string().nullish(),
  trade_date: TimestampSchema.nullish(),
  settlement_date: TimestampSchema.nullish(),
  amount: z.number().nullable(),
  currency: z.object({ code: CurrencySchema }).nullable(),
  description: z.string(),
  type: z.string().min(1),
});
export type Activity = z.infer<typeof ActivitySchema>;

export const ActivitiesPageSchema = z.object({
  data: z.array(ActivitySchema),
  pagination: z.object({
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive(),
    total: z.number().int().nonnegative(),
  }),
});
