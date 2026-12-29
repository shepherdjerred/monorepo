/**
 * Internal parsing helpers for active loan servicer statements and CSVs.
 */

import {
  type Cents,
  formatCents,
} from "@shepherdjerred/finance/engine/money.ts";
import { parseCsvRows, parseUsDate, tryParseDollarsToCents } from "./utils.ts";

// Audi Financial PDFs use Type3 fonts that often split glyphs with spaces, so
// matching runs on whitespace-stripped lines.
export const AUDI_ACCOUNT_PATTERN = /AccountNumber:?(\d{6,})/i;
export const AUDI_PAYMENT_PATTERN =
  /PaymentReceived(\d{2})\/(\d{2})\/(\d{4})\$([\d,]+\.\d{2})/i;
export const AUDI_PRINCIPAL_PATTERN = /^Principal\$([\d,]+\.\d{2})$/i;
export const AUDI_INTEREST_PATTERN = /^Interest\$([\d,]+\.\d{2})$/i;
export const AUDI_BALANCE_PATTERN = /CurrentBalance\**\$([\d,]+\.\d{2})/i;

// Edfinancial email / statement text patterns (linear-time)
export const EDF_DATE_PATTERN =
  /(?:Payment Date|Effective Date|Date):[ \t]*(\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2})/i;
export const EDF_TOTAL_PATTERN =
  /(?:Total Payment|Payment Amount|Amount Paid):[ \t]*\$?([\d,]+\.\d{2})/i;
export const EDF_PRINCIPAL_PATTERN =
  /(?:Applied to )?Principal:[ \t]*\$?([\d,]+\.\d{2})/i;
export const EDF_INTEREST_PATTERN =
  /(?:Applied to )?Interest:[ \t]*\$?([\d,]+\.\d{2})/i;
export const EDF_BALANCE_PATTERN =
  /(?:Remaining Balance|Current Balance|Principal Balance):[ \t]*\$?([\d,]+\.\d{2})/i;

export function firstCapture(
  lines: readonly string[],
  pattern: RegExp,
): string | undefined {
  for (const line of lines) {
    const match = pattern.exec(line);
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return undefined;
}

export function firstMatch(
  lines: readonly string[],
  pattern: RegExp,
): RegExpExecArray | undefined {
  for (const line of lines) {
    const match = pattern.exec(line);
    if (match !== null) {
      return match;
    }
  }
  return undefined;
}

export function parseLineCents(
  lines: readonly string[],
  pattern: RegExp,
): Cents | undefined {
  const raw = firstCapture(lines, pattern);
  return raw === undefined ? undefined : tryParseDollarsToCents(raw);
}

export function parsePatternCents(
  text: string,
  pattern: RegExp,
): Cents | undefined {
  const raw = pattern.exec(text)?.[1];
  return raw === undefined ? undefined : tryParseDollarsToCents(raw);
}

export function parseFlexibleIsoDate(
  raw: string | undefined,
): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  return raw.includes("/") ? parseUsDate(raw) : raw;
}

export function assertPiConservation(input: {
  readonly label: string;
  readonly date: string;
  readonly principalCents: Cents;
  readonly interestCents: Cents;
  readonly paymentAmountCents: Cents;
}): void {
  const { label, date, principalCents, interestCents, paymentAmountCents } =
    input;
  if (principalCents + interestCents !== paymentAmountCents) {
    throw new Error(
      `${label} (${date}): principal ${formatCents(principalCents)} + interest ${formatCents(interestCents)} != ${formatCents(paymentAmountCents)}`,
    );
  }
}

export type NettedCsvBucket = {
  principalCents: Cents;
  interestCents: Cents;
  totalCents: Cents;
};

function parseCsvFieldCents(fields: readonly string[], index: number): Cents {
  return tryParseDollarsToCents(fields[index] ?? "") ?? 0n;
}

export function accumulateEdfinancialCsv(text: string): {
  readonly byDate: Map<string, NettedCsvBucket>;
  readonly principalAdvancedCents: Cents;
} {
  const byDate = new Map<string, NettedCsvBucket>();
  let principalAdvancedCents = 0n;

  for (const fields of parseCsvRows(text)) {
    const first = (fields[0] ?? "").trim();
    const date = first.endsWith("Date") ? undefined : parseUsDate(first);
    if (date === undefined) {
      continue;
    }
    const desc = (fields[1] ?? "").trim().toUpperCase();
    const principal = parseCsvFieldCents(fields, 2);
    if (desc === "DISBURSEMENT" || desc === "CAPITALIZED INTEREST") {
      principalAdvancedCents += principal;
      continue;
    }
    if (desc !== "PAYMENT") {
      continue;
    }
    const prev = byDate.get(date) ?? {
      principalCents: 0n,
      interestCents: 0n,
      totalCents: 0n,
    };
    byDate.set(date, {
      principalCents: prev.principalCents + principal,
      interestCents: prev.interestCents + parseCsvFieldCents(fields, 3),
      totalCents: prev.totalCents + parseCsvFieldCents(fields, 5),
    });
  }

  return { byDate, principalAdvancedCents };
}
