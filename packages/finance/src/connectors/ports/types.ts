import { z } from "zod";

export const ConnectorTierSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export type ConnectorTier = z.infer<typeof ConnectorTierSchema>;

export const CredentialClassSchema = z.enum([
  "oauth_token",
  "api_key",
  "setup_token",
  "webhook_hmac",
  "session_cookie",
  "refresh_token",
  "mtls_cert",
]);
export type CredentialClass = z.infer<typeof CredentialClassSchema>;

export const AccountTypeSchema = z.enum([
  "checking",
  "savings",
  "credit_card",
  "brokerage",
  "retirement_401k",
  "hsa",
  "education_529",
  "crypto",
  "cash",
  "loan",
  "other",
]);
export type AccountType = z.infer<typeof AccountTypeSchema>;

export const CurrencyCodeSchema = z
  .string()
  .trim()
  .min(3)
  .max(10)
  .transform((value) => value.toUpperCase());

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u, "Expected ISO date YYYY-MM-DD");

export const IsoTimestampSchema = z
  .string()
  .min(10)
  .refine(
    (value) => !Number.isNaN(Date.parse(value)),
    "Expected ISO timestamp",
  );

export const NormalizedBalanceSchema = z.object({
  accountExternalId: z.string().min(1),
  currentCents: z.number().int(),
  availableCents: z.number().int().optional(),
  limitCents: z.number().int().optional(),
  currency: CurrencyCodeSchema,
  asOf: IsoTimestampSchema,
});
export type NormalizedBalance = z.infer<typeof NormalizedBalanceSchema>;

export const NormalizedAccountSchema = z.object({
  externalId: z.string().min(1),
  institutionName: z.string().min(1),
  name: z.string().min(1),
  mask: z.string().min(1).optional(),
  type: AccountTypeSchema,
  currency: CurrencyCodeSchema,
  balance: NormalizedBalanceSchema,
  adapterKey: z.string().min(1),
  metadata: z.record(z.string(), z.string()).optional(),
});
export type NormalizedAccount = z.infer<typeof NormalizedAccountSchema>;

export const NormalizedLineItemSchema = z.object({
  description: z.string().min(1),
  sku: z.string().min(1).optional(),
  quantity: z.number(),
  unitPriceCents: z.number().int(),
  totalCents: z.number().int(),
  taxCents: z.number().int().optional(),
  category: z.string().min(1).optional(),
});
export type NormalizedLineItem = z.infer<typeof NormalizedLineItemSchema>;

export const NormalizedTransactionSchema = z.object({
  externalId: z.string().min(1),
  accountExternalId: z.string().min(1),
  dedupHash: z.string().regex(/^[a-f0-9]{64}$/u, "Expected SHA-256 hex digest"),
  postedDate: IsoDateSchema,
  authorizedDate: IsoDateSchema.optional(),
  amountCents: z.number().int(),
  currency: CurrencyCodeSchema,
  merchantName: z.string().min(1),
  statementDescription: z.string().min(1),
  pending: z.boolean(),
  category: z.string().min(1).optional(),
  lineItems: z.array(NormalizedLineItemSchema).optional(),
  adapterKey: z.string().min(1),
  rawHint: z.string().min(1).optional(),
});
export type NormalizedTransaction = z.infer<typeof NormalizedTransactionSchema>;

export const AssetClassSchema = z.enum([
  "equity",
  "etf",
  "mutual_fund",
  "crypto",
  "bond",
  "cash",
  "other",
]);
export type AssetClass = z.infer<typeof AssetClassSchema>;

export const NormalizedSecuritySchema = z.object({
  symbol: z.string().min(1),
  name: z.string().min(1),
  assetClass: AssetClassSchema,
  cusip: z.string().min(1).optional(),
  isin: z.string().min(1).optional(),
  currency: CurrencyCodeSchema,
});
export type NormalizedSecurity = z.infer<typeof NormalizedSecuritySchema>;

export const NormalizedHoldingSchema = z.object({
  accountExternalId: z.string().min(1),
  security: NormalizedSecuritySchema,
  quantity: z.number(),
  costBasisCents: z.number().int().optional(),
  marketValueCents: z.number().int(),
  marketPriceCents: z.number().int(),
  asOf: IsoTimestampSchema,
  adapterKey: z.string().min(1),
});
export type NormalizedHolding = z.infer<typeof NormalizedHoldingSchema>;

export const NormalizedPriceQuoteSchema = z.object({
  symbol: z.string().min(1),
  priceCents: z.number().int(),
  currency: CurrencyCodeSchema,
  previousCloseCents: z.number().int().optional(),
  changeCents: z.number().int().optional(),
  asOf: IsoTimestampSchema,
  source: z.string().min(1),
});
export type NormalizedPriceQuote = z.infer<typeof NormalizedPriceQuoteSchema>;

export const ConnectorDriftKindSchema = z.enum([
  "schema_drift",
  "needs_auth",
  "rate_limited",
]);
export type ConnectorDriftKind = z.infer<typeof ConnectorDriftKindSchema>;

export const ConnectorDriftSignalSchema = z.object({
  kind: ConnectorDriftKindSchema,
  adapterKey: z.string().min(1),
  message: z.string().min(1),
  httpStatus: z.number().int().optional(),
  endpoint: z.string().min(1).optional(),
  issues: z.array(z.string()).optional(),
  retryAfterSeconds: z.number().int().nonnegative().optional(),
  detectedAt: IsoTimestampSchema,
});
export type ConnectorDriftSignal = z.infer<typeof ConnectorDriftSignalSchema>;

export const ConnectorSyncResultSchema = z.object({
  adapterKey: z.string().min(1),
  tier: ConnectorTierSchema,
  syncedAt: IsoTimestampSchema,
  accounts: z.array(NormalizedAccountSchema),
  transactions: z.array(NormalizedTransactionSchema),
  balances: z.array(NormalizedBalanceSchema),
  holdings: z.array(NormalizedHoldingSchema).optional(),
  warnings: z.array(z.string()),
  driftSignals: z.array(ConnectorDriftSignalSchema),
});
export type ConnectorSyncResult = z.infer<typeof ConnectorSyncResultSchema>;

export class ConnectorError extends Error {
  readonly signal: ConnectorDriftSignal;

  constructor(signal: ConnectorDriftSignal) {
    super(`[${signal.adapterKey}] (${signal.kind}) ${signal.message}`);
    this.name = "ConnectorError";
    this.signal = signal;
  }
}

export class ConnectorDriftError extends ConnectorError {
  constructor(
    kind: "schema_drift",
    params: {
      readonly adapterKey: string;
      readonly message: string;
      readonly endpoint?: string | undefined;
      readonly httpStatus?: number | undefined;
      readonly issues?: readonly string[] | undefined;
    },
  ) {
    super({
      kind,
      adapterKey: params.adapterKey,
      message: params.message,
      ...(params.endpoint === undefined ? {} : { endpoint: params.endpoint }),
      ...(params.httpStatus === undefined
        ? {}
        : { httpStatus: params.httpStatus }),
      ...(params.issues === undefined ? {} : { issues: [...params.issues] }),
      detectedAt: new Date().toISOString(),
    });
    this.name = "ConnectorDriftError";
  }
}

export class ConnectorAuthError extends ConnectorError {
  constructor(
    kind: "needs_auth",
    params: {
      readonly adapterKey: string;
      readonly message: string;
      readonly endpoint?: string | undefined;
      readonly httpStatus?: number | undefined;
    },
  ) {
    super({
      kind,
      adapterKey: params.adapterKey,
      message: params.message,
      ...(params.endpoint === undefined ? {} : { endpoint: params.endpoint }),
      ...(params.httpStatus === undefined
        ? {}
        : { httpStatus: params.httpStatus }),
      detectedAt: new Date().toISOString(),
    });
    this.name = "ConnectorAuthError";
  }
}

export class ConnectorRateLimitError extends ConnectorError {
  constructor(
    kind: "rate_limited",
    params: {
      readonly adapterKey: string;
      readonly message: string;
      readonly endpoint?: string | undefined;
      readonly httpStatus?: number | undefined;
      readonly retryAfterSeconds?: number | undefined;
    },
  ) {
    super({
      kind,
      adapterKey: params.adapterKey,
      message: params.message,
      ...(params.endpoint === undefined ? {} : { endpoint: params.endpoint }),
      ...(params.httpStatus === undefined
        ? {}
        : { httpStatus: params.httpStatus }),
      ...(params.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: params.retryAfterSeconds }),
      detectedAt: new Date().toISOString(),
    });
    this.name = "ConnectorRateLimitError";
  }
}

export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
    return `${path}: ${issue.message}`;
  });
}

export function parseWithDriftGuard<T>(
  schema: z.ZodType<T>,
  payload: unknown,
  context: {
    readonly adapterKey: string;
    readonly endpoint: string;
  },
): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const issues = formatZodIssues(parsed.error);
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: context.adapterKey,
      endpoint: context.endpoint,
      message: `Upstream payload failed strict schema validation (${String(issues.length)} issue(s))`,
      issues,
    });
  }
  return parsed.data;
}

export function parseDecimalDollarsToCents(
  value: number | string,
  context: {
    readonly adapterKey: string;
    readonly field: string;
    readonly endpoint?: string;
  },
): number {
  const numeric = typeof value === "number" ? value : Number(value.trim());
  if (!Number.isFinite(numeric)) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: context.adapterKey,
      endpoint: context.endpoint,
      message: `Invalid monetary amount for ${context.field}: ${String(value)}`,
      issues: [`${context.field}: expected finite decimal amount`],
    });
  }
  return Math.round(numeric * 100);
}

export function parseMicrosToCents(
  micros: number,
  context: {
    readonly adapterKey: string;
    readonly field: string;
    readonly endpoint?: string;
  },
): number {
  if (!Number.isFinite(micros)) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: context.adapterKey,
      endpoint: context.endpoint,
      message: `Invalid micro-dollar amount for ${context.field}: ${String(micros)}`,
      issues: [`${context.field}: expected finite micro-dollar integer`],
    });
  }
  return Math.round(micros / 10_000);
}

export function normalizeToIsoDate(
  value: string | number,
  context: {
    readonly adapterKey: string;
    readonly field: string;
    readonly endpoint?: string;
  },
): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ConnectorDriftError("schema_drift", {
        adapterKey: context.adapterKey,
        endpoint: context.endpoint,
        message: `Invalid epoch timestamp for ${context.field}`,
      });
    }
    const ms = Math.abs(value) < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const trimmed = value.trim();
  const dateOnly = /^(\d{4}-\d{2}-\d{2})/u.exec(trimmed);
  if (dateOnly?.[1] !== undefined) {
    return dateOnly[1];
  }
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    throw new ConnectorDriftError("schema_drift", {
      adapterKey: context.adapterKey,
      endpoint: context.endpoint,
      message: `Invalid date string for ${context.field}: ${value}`,
    });
  }
  return new Date(parsed).toISOString().slice(0, 10);
}
