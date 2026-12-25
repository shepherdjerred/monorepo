import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { getScoutClientRuleGroup } from "./client-rules.ts";
import { getScoutReportLakeRuleGroup } from "./report-lake-rules.ts";

/** The Scout rule groups that live in this directory. */
export function getScoutFeatureRuleGroups(): PrometheusRuleSpecGroups[] {
  return [getScoutClientRuleGroup(), getScoutReportLakeRuleGroup()];
}
