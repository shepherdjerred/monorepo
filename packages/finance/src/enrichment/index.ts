/**
 * Unified facade for the provider-agnostic transaction enrichment and
 * categorization pipeline. Individual modules (`types.ts`, `categorizer.ts`,
 * `pipeline.ts`, `vendors/*`) can also be imported directly.
 */

import * as categorizer from "./categorizer.ts";
import * as memory from "./memory.ts";
import * as pipeline from "./pipeline.ts";
import * as types from "./types.ts";
import * as amazon from "./vendors/amazon.ts";
import * as apple from "./vendors/apple.ts";
import * as costco from "./vendors/costco.ts";
import * as loanStatement from "./vendors/loan-statement.ts";
import * as schwabEquity from "./vendors/schwab-equity.ts";
import * as usaa from "./vendors/usaa.ts";
import * as venmo from "./vendors/venmo.ts";
import * as workdayPayslip from "./vendors/workday-payslip.ts";

export const financeEnrichment = {
  types,
  memory,
  categorizer,
  pipeline,
  vendors: {
    costco,
    amazon,
    usaa,
    venmo,
    apple,
    workdayPayslip,
    schwabEquity,
    loanStatement,
  },
} as const;

export const runEnrichmentPipeline = pipeline.runEnrichmentPipeline;
export const categorizeTransaction = categorizer.categorizeTransaction;
export const HistoricalMemoryIndex = memory.HistoricalMemoryIndex;
export const ACTIVE_VENDORS = types.ACTIVE_VENDORS;
export const NOTE_PREFIX = types.NOTE_PREFIX;
