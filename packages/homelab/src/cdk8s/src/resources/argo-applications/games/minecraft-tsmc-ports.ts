import { getMinecraftLiveMapPort } from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/minecraft-ports.ts";
import {
  TSMC_METRICS_PORT,
  TSMC_METRICS_PORT_NAME,
} from "@shepherdjerred/homelab/cdk8s/src/misc/minecraft/tsmc-metrics.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

// MCBridge agent API (packages/the-storm/plugin/bridge); port-forward only.
const MC_BRIDGE_PORT = 25_580;
const BEDROCK_PORT = 19_132;
const BEDROCK_NODE_PORT = 30_004;
const VOICE_CHAT_PORT = 24_454;
const VOICE_CHAT_NODE_PORT = 30_006;

/**
 * Keep the RakNet and NetherNet container ports without a chart Service.
 * `service.enabled` is what adds the container port. `embedded` puts that port
 * on the ClusterIP Service and skips `minecraft-tsmc-<name>`. This cluster
 * allocates a NodePort number once, so a second Service cannot also take
 * 30004 for TCP.
 */
function bedrockContainerPort(protocol: "TCP" | "UDP", name: string) {
  return {
    service: {
      enabled: true,
      embedded: true,
      port: BEDROCK_PORT,
    },
    protocol,
    containerPort: BEDROCK_PORT,
    name,
    ingress: { enabled: false },
  };
}

/**
 * Public Bedrock on node 30004. UDP is RakNet. TCP is NetherNet signaling.
 * The router publishes both as 19132 and, for saved servers, as 30004.
 * Gameplay stays on the separate UDP 30005 Service.
 */
export function bedrockNodePortService(namespace: string): object {
  const chartVersion = versions.minecraft;
  return {
    apiVersion: "v1",
    kind: "Service",
    metadata: {
      name: "minecraft-tsmc-bedrock",
      namespace,
      labels: {
        app: "minecraft-tsmc-bedrock",
        chart: `minecraft-${chartVersion}`,
        release: "minecraft-tsmc",
        heritage: "Helm",
        "app.kubernetes.io/name": "minecraft",
        "app.kubernetes.io/instance": "minecraft-tsmc",
        "app.kubernetes.io/version": chartVersion,
      },
    },
    spec: {
      type: "NodePort",
      externalTrafficPolicy: "Local",
      selector: { app: "minecraft-tsmc" },
      ports: [
        {
          name: "bedrock",
          port: BEDROCK_PORT,
          targetPort: "bedrock",
          nodePort: BEDROCK_NODE_PORT,
          protocol: "UDP",
        },
        {
          name: "nether-signal",
          port: BEDROCK_PORT,
          targetPort: "nether-signal",
          nodePort: BEDROCK_NODE_PORT,
          protocol: "TCP",
        },
      ],
    },
  };
}

export function minecraftTsmcExtraPorts() {
  return [
    getMinecraftLiveMapPort(),
    bedrockContainerPort("UDP", "bedrock"),
    bedrockContainerPort("TCP", "nether-signal"),
    {
      // NetherNet gameplay. Geyser tells clients to use the IPv4-only
      // address ipv4.ddns.sjer.red:19133 after the signaling handshake.
      // This port is not what players type.
      service: {
        enabled: true,
        type: "NodePort",
        port: 19_133,
        nodePort: 30_005,
        externalTrafficPolicy: "Local",
      },
      protocol: "UDP",
      containerPort: 19_133,
      name: "bedrock-webrtc",
      ingress: { enabled: false },
    },
    {
      // Simple Voice Chat proximity/group UDP. Forwarded from public UDP 24454
      // on the router to NodePort 30006; clients reach mc.ts-mc.net:24454.
      service: {
        enabled: true,
        type: "NodePort",
        port: VOICE_CHAT_PORT,
        nodePort: VOICE_CHAT_NODE_PORT,
        externalTrafficPolicy: "Local",
      },
      protocol: "UDP",
      containerPort: VOICE_CHAT_PORT,
      name: "voicechat",
      ingress: { enabled: false },
    },
    {
      // The Storm's Prometheus exporter. Embedded in the ClusterIP Service
      // so the ServiceMonitor in createMinecraftTsmcResources selects it.
      service: { enabled: true, embedded: true, port: TSMC_METRICS_PORT },
      protocol: "TCP",
      containerPort: TSMC_METRICS_PORT,
      name: TSMC_METRICS_PORT_NAME,
      ingress: { enabled: false },
    },
    {
      // MCBridge (mc-harness agent API). No Service or ingress: agents
      // reach it only through `kubectl port-forward` with the bearer token.
      service: { enabled: false, port: MC_BRIDGE_PORT },
      protocol: "TCP",
      containerPort: MC_BRIDGE_PORT,
      name: "bridge",
      ingress: { enabled: false },
    },
  ];
}
