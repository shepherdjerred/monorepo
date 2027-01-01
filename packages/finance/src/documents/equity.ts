/** Schwab Equity Award Center exports: every RSU release and its taxes. */

import {
  parseSchwabEquityCsv,
  type SchwabRsuVest,
} from "@shepherdjerred/finance/enrichment/vendors/schwab-equity.ts";
import type { DocumentRecords } from "./records.ts";
import { textContent } from "./text.ts";
import { parseGrants } from "./grants.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

export function parseEquityAwards(content: DocumentContent): DocumentRecords {
  if (content.format === "awards") return parseGrants(content);
  const items: SchwabRsuVest[] = parseSchwabEquityCsv(
    textContent(content, "CSV"),
  );
  if (items.length === 0) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No share releases in this Equity Award Center export",
    );
  }
  return { type: "vests", items };
}
