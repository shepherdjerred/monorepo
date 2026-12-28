import { getExternalAccountRuleGroups } from "./rules/external-accounts/index.ts";
import { getR2CostRuleGroups } from "./rules/storage/r2-cost.ts";
import { getBackblazeCostRuleGroups } from "./rules/storage/backblaze-cost.ts";
import { getPinterestAdsRuleGroups } from "./rules/external-accounts/pinterest-ads.ts";

export function externalAccountRuleSpecs() {
  return [
    {
      name: "prometheus-external-accounts-rules",
      groups: getExternalAccountRuleGroups(),
    },
    { name: "prometheus-r2-cost-rules", groups: getR2CostRuleGroups() },
    {
      name: "prometheus-object-storage-cost-rules",
      groups: getBackblazeCostRuleGroups(),
    },
    {
      name: "prometheus-pinterest-ads-rules",
      groups: getPinterestAdsRuleGroups(),
    },
  ];
}
