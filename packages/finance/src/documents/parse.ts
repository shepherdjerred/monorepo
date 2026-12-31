/** Turns one file into records, or says why it could not. */

import { parseBrokerageExport } from "./brokerage.ts";
import { parseCostcoDocument } from "./costco.ts";
import { parseEquityAwards } from "./equity.ts";
import {
  parseAudiStatement,
  parseEdfinancialExport,
  parsePenFedStatement,
} from "./loan.ts";
import { parsePayslips } from "./payslip.ts";
import type { DocumentRecords } from "./records.ts";
import {
  type DocumentContent,
  type DocumentErrorCode,
  type DocumentKind,
  DocumentParseError,
} from "./types.ts";
import { parseUsaaBill } from "./usaa.ts";
import { parseVenmoStatement } from "./venmo.ts";

const PARSERS: Readonly<
  Record<DocumentKind, (content: DocumentContent) => DocumentRecords>
> = {
  payslip: parsePayslips,
  "schwab-equity": parseEquityAwards,
  "schwab-brokerage": parseBrokerageExport,
  venmo: parseVenmoStatement,
  usaa: parseUsaaBill,
  costco: parseCostcoDocument,
  audi: parseAudiStatement,
  penfed: parsePenFedStatement,
  edfinancial: parseEdfinancialExport,
};

export type DocumentParseResult =
  | { readonly ok: true; readonly records: DocumentRecords }
  | {
      readonly ok: false;
      readonly error: {
        readonly code: DocumentErrorCode;
        readonly message: string;
      };
    };

export function parseDocument(
  kind: DocumentKind,
  content: DocumentContent,
): DocumentParseResult {
  try {
    return { ok: true, records: PARSERS[kind](content) };
  } catch (error) {
    if (!(error instanceof DocumentParseError)) throw error;
    return { ok: false, error: { code: error.code, message: error.message } };
  }
}
