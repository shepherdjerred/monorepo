/** Maps a payslip onto the `payslips` table's columns. */

import { type Cents, sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  type PayslipRecord,
  recordsToJson,
} from "@shepherdjerred/finance/documents/records.ts";
import type { PayslipFields, PayslipKey } from "./delegates.ts";

const HEALTH_LABELS = /^(?:medical|dental|vision)\b/i;
const MATCH_LABELS = /401\s*\(?k.*match/i;

function sumLabels(lines: PayslipRecord["lines"], pattern: RegExp): Cents {
  return sumCents(
    lines
      .filter((line) => pattern.test(line.label))
      .map((line) => line.amountCents),
  );
}

export function payslipKey(payslip: PayslipRecord): PayslipKey {
  return {
    employer: payslip.employer,
    payDate: new Date(payslip.payDate),
    periodStart: new Date(payslip.periodStart),
    periodEnd: new Date(payslip.periodEnd),
  };
}

export function payslipFields(
  payslip: PayslipRecord,
  documentId: string,
): PayslipFields {
  const named = {
    federalTaxCents: payslip.federalTaxCents,
    // Washington has no income tax; these are its payroll premiums.
    stateTaxCents: payslip.waPfmlCents + payslip.waCaresCents,
    ficaTaxCents: payslip.socialSecurityCents + payslip.medicareCents,
    retirement401kCents:
      payslip.retirement401kPreTaxCents + payslip.retirement401kRothCents,
    hsaCents: payslip.hsaCents,
    healthInsuranceCents: sumLabels(payslip.lines, HEALTH_LABELS),
  };
  const withheldCents =
    payslip.employeeTaxesCents +
    payslip.preTaxDeductionsCents +
    payslip.postTaxDeductionsCents;
  return {
    ...named,
    grossPayCents: payslip.grossPayCents,
    netPayCents: payslip.netPayCents,
    employerMatchCents: sumLabels(payslip.employerLines, MATCH_LABELS),
    otherDeductionsCents: withheldCents - sumCents(Object.values(named)),
    lineItems: recordsToJson({ type: "payslips", items: [payslip] }).items,
    documentId,
  };
}
