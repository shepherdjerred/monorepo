import type { HelmValuesForChart } from "@shepherdjerred/homelab/cdk8s/src/misc/typed-helm-parameters.ts";

type MinecraftServerValues = NonNullable<
  HelmValuesForChart<"minecraft">["minecraftServer"]
>;
type MinecraftPort = NonNullable<MinecraftServerValues["extraPorts"]>[number];

export const MINECRAFT_LIVEMAP_PORT = 8100;

export function getMinecraftLiveMapPort(): MinecraftPort {
  return {
    // The companion Service reaches the BlueMap listener by number.
    service: { enabled: false },
    protocol: "TCP",
    containerPort: MINECRAFT_LIVEMAP_PORT,
    name: "livemap",
    ingress: { enabled: false },
  };
}
