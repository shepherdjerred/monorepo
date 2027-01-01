/**
 * What each document yields, as stored in `ArchivedDocument.metadata`. JSON has
 * no bigint, so cents are stored as strings.
 */

import { z } from "zod";
import type { DocumentKind } from "./types.ts";

const cents = z
  .string()
  .regex(/^-?\d+$/)
  .transform(BigInt);
const day = z.iso.date();

const PayslipLineSchema = z.object({ label: z.string(), amountCents: cents });

const PayslipRecordSchema = z.object({
  employer: z.string(),
  periodStart: day,
  periodEnd: day,
  payDate: day,
  state: z.literal("WA"),
  stateIncomeTaxCents: z.literal("0").transform((): 0n => 0n),
  grossPayCents: cents,
  netPayCents: cents,
  preTaxDeductionsCents: cents,
  postTaxDeductionsCents: cents,
  employeeTaxesCents: cents,
  federalTaxCents: cents,
  socialSecurityCents: cents,
  medicareCents: cents,
  waPfmlCents: cents,
  waCaresCents: cents,
  retirement401kPreTaxCents: cents,
  retirement401kRothCents: cents,
  esppCents: cents,
  hsaCents: cents,
  lines: z.array(PayslipLineSchema),
  /** Paid by the employer on top of gross, such as a 401(k) match. */
  employerLines: z.array(PayslipLineSchema),
});

const VestRecordSchema = z.object({
  vestDate: day,
  symbol: z.string(),
  grantId: z.string(),
  sharesVested: z.number(),
  fmvCents: cents,
  grossValueCents: cents,
  sharesWithheld: z.number(),
  netShares: z.number(),
  taxesWithheldCents: cents,
});

const GrantSchema = z.object({
  asOf: day,
  grantDate: day,
  grantId: z.string(),
  symbol: z.string(),
  unvested: z.int().nonnegative(),
  valueCents: cents,
  schedule: z.array(z.object({ date: day, shares: z.int().positive() })),
});

export type Grant = z.output<typeof GrantSchema>;
export type Release = z.output<typeof VestRecordSchema>;

const CashMovementSchema = z.object({
  type: z.enum(["transfer", "interest"]),
  date: day,
  /** Positive when cash enters the brokerage. */
  amountCents: cents,
});

const ShareSaleSchema = z.object({
  symbol: z.string(),
  soldDate: day,
  quantity: z.number(),
  proceedsCents: cents,
  costBasisCents: cents,
  gainLossCents: cents,
});

const VenmoRecordSchema = z.object({
  transactionId: z.string(),
  date: day,
  direction: z.enum(["sent", "received"]),
  counterparty: z.string(),
  amountCents: cents,
  memo: z.string(),
});

const InsuranceBillSchema = z.object({
  statementDate: day,
  draftDate: day,
  totalAmountCents: cents,
  autoAmountCents: cents,
  rentersAmountCents: cents,
});

const ReceiptSchema = z.object({
  orderId: z.string(),
  source: z.enum(["warehouse", "online"]),
  date: day,
  items: z.array(
    z.object({
      title: z.string(),
      priceCents: cents,
      discountCents: cents,
      netPriceCents: cents,
    }),
  ),
  subtotalCents: cents,
  taxCents: cents,
  totalCents: cents,
});

const LoanPaymentSchema = z.object({
  servicer: z.enum(["audi-financial", "edfinancial", "penfed"]),
  loanId: z.string(),
  date: day,
  paymentAmountCents: cents,
  principalCents: cents,
  interestCents: cents,
  balanceAfterCents: cents,
});

export const DocumentRecordsSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("payslips"),
    items: z.array(PayslipRecordSchema),
  }),
  z.object({ type: z.literal("vests"), items: z.array(VestRecordSchema) }),
  z.object({ type: z.literal("grants"), items: z.array(GrantSchema) }),
  z.object({
    type: z.literal("cash-movements"),
    items: z.array(CashMovementSchema),
  }),
  z.object({ type: z.literal("share-sales"), items: z.array(ShareSaleSchema) }),
  z.object({
    type: z.literal("venmo-payments"),
    items: z.array(VenmoRecordSchema),
  }),
  z.object({
    type: z.literal("insurance-bills"),
    items: z.array(InsuranceBillSchema),
  }),
  z.object({ type: z.literal("receipts"), items: z.array(ReceiptSchema) }),
  z.object({
    type: z.literal("loan-payments"),
    items: z.array(LoanPaymentSchema),
  }),
]);

export type DocumentRecords = z.output<typeof DocumentRecordsSchema>;
export type PayslipRecord = z.output<typeof PayslipRecordSchema>;
export type CashMovement = z.output<typeof CashMovementSchema>;
export type ShareSale = z.output<typeof ShareSaleSchema>;
export type VenmoRecord = z.output<typeof VenmoRecordSchema>;
export type InsuranceBill = z.output<typeof InsuranceBillSchema>;
export type ReceiptRecord = z.output<typeof ReceiptSchema>;
export type LoanPaymentRecord = z.output<typeof LoanPaymentSchema>;

/** An imported document, as the grooming run reads it back. */
export type StoredDocument = {
  readonly id: string;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly records: DocumentRecords;
};

const StoredRecordsSchema = z.object({
  type: z.string(),
  items: z.array(z.json()),
});

/** JSON that `DocumentRecordsSchema` reads back. */
export function recordsToJson(
  records: DocumentRecords,
): z.output<typeof StoredRecordsSchema> {
  const text = JSON.stringify(records, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
  return StoredRecordsSchema.parse(JSON.parse(text));
}

function recordDates(records: DocumentRecords): string[] {
  switch (records.type) {
    case "grants":
      return records.items.map((item) => item.asOf);
    case "payslips":
      return records.items.map((item) => item.payDate);
    case "vests":
      return records.items.map((item) => item.vestDate);
    case "share-sales":
      return records.items.map((item) => item.soldDate);
    case "insurance-bills":
      return records.items.map((item) => item.statementDate);
    case "cash-movements":
    case "venmo-payments":
    case "receipts":
    case "loan-payments":
      return records.items.map((item) => item.date);
  }
}

/** The newest date the document covers; null when it holds no records. */
export function latestRecordDate(records: DocumentRecords): string | null {
  return recordDates(records).toSorted().at(-1) ?? null;
}
