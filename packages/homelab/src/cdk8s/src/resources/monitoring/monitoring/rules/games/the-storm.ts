import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { getMinecraftTsmcRuleGroups } from "./minecraft-tsmc.ts";
import { getStormCompanionRuleGroups } from "./storm-companions.ts";

/** The game server's health and that of the services beside it. */
export function getTheStormRuleGroups(): PrometheusRuleSpecGroups[] {
  return [...getMinecraftTsmcRuleGroups(), ...getStormCompanionRuleGroups()];
}
