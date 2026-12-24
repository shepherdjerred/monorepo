import { llmGatewayArchiveBodiesCutRule } from "./archive.ts";
import { llmGatewayBudgetTotalsWrongRule } from "./budget-totals.ts";

/** Alerts on what the gateway stores, as opposed to the requests it serves. */
export const llmGatewayStorageRules = [
  llmGatewayArchiveBodiesCutRule,
  llmGatewayBudgetTotalsWrongRule,
];
