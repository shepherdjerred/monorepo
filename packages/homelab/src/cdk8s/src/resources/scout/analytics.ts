import type { Stage } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/topology.ts";
import { siteAnalyticsConfiguration } from "@shepherdjerred/homelab/cdk8s/src/misc/analytics.ts";

export function scoutAnalyticsConfiguration(stage: Stage) {
  return siteAnalyticsConfiguration(`scout-${stage}`);
}
