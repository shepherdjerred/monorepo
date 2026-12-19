import { IntOrString } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  ERRORS_INGEST_ENDPOINT,
  FLAGS_EVALUATION_ENDPOINT,
  FLAGS_MANAGEMENT_ENDPOINT,
  LLM_GATEWAY_ENDPOINT,
  LLM_PROXY_ENDPOINT,
  OTLP_GATEWAY_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  PROD_NODE_INTERNAL_IP,
  PROD_NODE_LAN_IP,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { CI_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";

/**
 * Peers, ports and whole rules that recur verbatim across namespace
 * NetworkPolicies.
 *
 * Nearly every workload needs cluster DNS, and most that talk to anything
 * outside the cluster need HTTPS to an unenumerable destination. Written out
 * inline these are the single most duplicated block in the chart tree, so they
 * live here as functions rather than as a shape each chart retypes.
 *
 * Each returns a fresh object: a NetworkPolicy spec is mutated during synth, so
 * handing the same literal to two charts would let one chart's rendering affect
 * the other's.
 */

/**
 * The home LAN. Traffic that reaches a pod through a `hostPort` or a NodePort
 * Service with `externalTrafficPolicy: Local` keeps the client's address, so
 * an Ingress policy on such a pod has to admit the clients by address.
 */
const HOME_LAN_CIDR = "192.168.1.0/24";

/** Every device on the home LAN, for a pod LAN clients connect to directly. */
export function homeLanPeer() {
  return { ipBlock: { cidr: HOME_LAN_CIDR } };
}

/** Every pod in the named namespace. */
export function nsPeer(name: string) {
  return {
    namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": name } },
  };
}

/** One TCP port. */
export function tcp(port: number) {
  return { port: IntOrString.fromNumber(port), protocol: "TCP" };
}

/** One UDP port, or with `endPort` the inclusive range that starts at it. */
export function udp(port: number, endPort?: number) {
  return {
    port: IntOrString.fromNumber(port),
    protocol: "UDP",
    ...(endPort === undefined ? {} : { endPort }),
  };
}

function namespaceIngressRule(namespace: string, ports?: readonly number[]) {
  return ports === undefined
    ? { from: [nsPeer(namespace)] }
    : { from: [nsPeer(namespace)], ports: ports.map((port) => tcp(port)) };
}

/**
 * Traffic from the Tailscale operator's ingress proxies, which run in the
 * `tailscale` namespace. Without `ports` the rule admits every port, which is
 * what the older charts render; name the ports for anything new.
 */
export function tailscaleIngressRule(ports?: readonly number[]) {
  return namespaceIngressRule("tailscale", ports);
}

/**
 * The namespace cloudflared, the public edge, runs in. The Cloudflare operator
 * creates the tunnel Deployment beside itself; the `cloudflare-tunnel`
 * namespace only holds the `ClusterTunnel` Application and has no pods.
 */
const CLOUDFLARE_TUNNEL_NAMESPACE = "cloudflare-operator-system";

/** The cloudflared pods, for a rule that also names other peers. */
export function cloudflareTunnelPeer() {
  return nsPeer(CLOUDFLARE_TUNNEL_NAMESPACE);
}

/** Traffic from cloudflared, the public edge. */
export function cloudflareTunnelIngressRule(ports?: readonly number[]) {
  return namespaceIngressRule(CLOUDFLARE_TUNNEL_NAMESPACE, ports);
}

/**
 * The in-cluster health probe from blackbox-exporter (`prometheus` namespace),
 * selected by its pod labels so sibling pods in `prometheus` (such as
 * `kubernetes-event-exporter`) are not admitted.
 */
export function blackboxProbeIngressRule(port: number) {
  return { from: [blackboxExporterPeer()], ports: [tcp(port)] };
}

/**
 * Traffic from every pod of the policy's own namespace, on every port.
 */
export function intraNamespaceRule() {
  return { from: [{ podSelector: {} }] };
}

/** Credentialless flag evaluation against Flags (`flags.flags`, HTTP 7361). */
export function flagsEgress() {
  const flags = FLAGS_EVALUATION_ENDPOINT;
  return { to: [flags.namespacePeer()], ports: [flags.tcp()] };
}

/** Authenticated flag management against Flags (`flags.flags`, HTTP 7360). */
export function flagsManagementEgress() {
  const flags = FLAGS_MANAGEMENT_ENDPOINT;
  return { to: [flags.namespacePeer()], ports: [flags.tcp()] };
}

/** In-cluster LLM reverse proxy (`llm-gateway.llm-gateway`, HTTP 7480). */
export function llmGatewayEgress() {
  return {
    to: [LLM_GATEWAY_ENDPOINT.peer()],
    ports: [LLM_GATEWAY_ENDPOINT.tcp()],
  };
}

/** In-cluster LLM CONNECT proxy (`llm-proxy.llm-gateway`, HTTP 8080). */
export function llmProxyEgress() {
  return {
    to: [LLM_PROXY_ENDPOINT.peer()],
    ports: [LLM_PROXY_ENDPOINT.tcp()],
  };
}

/** OTLP/HTTP to the trace gateway (`alloy-gateway.alloy-gateway`, 4318). */
export function otlpEgress() {
  const gateway = OTLP_GATEWAY_ENDPOINT;
  return { to: [gateway.namespacePeer()], ports: [gateway.tcp()] };
}

/** In-cluster Sentry envelope ingest against Errors (`errors-ingest.errors`, HTTP 7371). */
export function errorsEgress() {
  return {
    to: [ERRORS_INGEST_ENDPOINT.peer()],
    ports: [ERRORS_INGEST_ENDPOINT.tcp()],
  };
}

/**
 * HTTP traffic to Loki's gateway (`loki-gateway.loki`). The Service publishes
 * port 80; the policy names the gateway pods' 8080. Used for both OTLP log
 * ingest (`/otlp/v1/logs`) and Loki push (`/loki/api/v1/push`).
 */
export function lokiGatewayEgress() {
  return {
    to: [
      {
        ...nsPeer("loki"),
        podSelector: {
          matchLabels: { "app.kubernetes.io/component": "gateway" },
        },
      },
    ],
    ports: [tcp(8080)],
  };
}

/**
 * OTLP/HTTP logs to Loki's gateway (`loki-gateway.loki/otlp/v1/logs`). The
 * Service publishes port 80; the policy names the gateway pods' 8080. Streambot
 * and the Temporal worker image send logs here by default whenever telemetry is
 * on.
 */
export function lokiOtlpEgress() {
  return lokiGatewayEgress();
}

/**
 * The Prometheus server pods in `prometheus`, excluding sibling workloads such
 * as `kubernetes-event-exporter`.
 */
export function prometheusServerPeer() {
  return {
    ...nsPeer("prometheus"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "prometheus",
        "app.kubernetes.io/instance": "prometheus-kube-prometheus-prometheus",
      },
    },
  };
}

/**
 * The Alertmanager pods in `prometheus`, excluding sibling workloads such as
 * `kubernetes-event-exporter`.
 */
export function alertmanagerPeer() {
  return {
    ...nsPeer("prometheus"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "alertmanager",
        "app.kubernetes.io/instance": "prometheus-kube-prometheus-alertmanager",
      },
    },
  };
}

/**
 * The Grafana pods in `prometheus`, excluding sibling workloads such as
 * `kubernetes-event-exporter`.
 */
export function grafanaPeer() {
  return {
    ...nsPeer("prometheus"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "grafana",
        "app.kubernetes.io/instance": "prometheus",
      },
    },
  };
}

/**
 * The blackbox-exporter pods in `prometheus`, excluding sibling workloads such
 * as `kubernetes-event-exporter`.
 */
export function blackboxExporterPeer() {
  return {
    ...nsPeer("prometheus"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "prometheus-blackbox-exporter",
        "app.kubernetes.io/instance": "prometheus-prometheus-blackbox-exporter",
      },
    },
  };
}

/**
 * The SeaweedFS S3 gateway (`seaweedfs-s3.seaweedfs`, 8333): the upstream
 * chart's S3 pods only, so the rule names no other pod of the namespace, such
 * as the policed `seaweedfs-backup`.
 */
export function seaweedfsEgress() {
  return {
    to: [
      {
        ...nsPeer("seaweedfs"),
        podSelector: {
          matchLabels: {
            "app.kubernetes.io/name": "seaweedfs",
            "app.kubernetes.io/instance": "seaweedfs",
            "app.kubernetes.io/component": "s3",
          },
        },
      },
    ],
    ports: [tcp(8333)],
  };
}

/**
 * The pods of one postgres-operator cluster in the policy's own namespace,
 * selected by the operator's cluster-name label.
 */
export function postgresEgress(cluster: string) {
  return {
    to: [{ podSelector: { matchLabels: postgresClusterPodLabels(cluster) } }],
    ports: [tcp(5432)],
  };
}

/**
 * The postgres-operator managing a cluster it created. It connects to the
 * database pods from its own namespace: SQL on 5432 to sync roles and
 * databases, and Patroni's REST API on 8008 for status, configuration and
 * switchover. Every Ingress policy on a cluster's pods needs this rule.
 */
export function postgresOperatorIngressRule() {
  return {
    from: [nsPeer("postgres-operator")],
    ports: [tcp(5432), tcp(8008)],
  };
}

/**
 * Cluster DNS (kube-dns), UDP and TCP on 53.
 *
 * The namespaceSelector is deliberately empty — kube-dns lives in kube-system
 * and every namespace needs to reach it, so this matches the pod by label
 * wherever it runs rather than pinning a namespace name.
 */
export function dnsEgressRule() {
  return {
    to: [
      {
        namespaceSelector: {},
        podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
      },
    ],
    ports: [
      { port: IntOrString.fromNumber(53), protocol: "UDP" },
      { port: IntOrString.fromNumber(53), protocol: "TCP" },
    ],
  };
}

/**
 * Outbound HTTPS to any public address.
 *
 * Excludes RFC 1918 and Tailscale CGNAT (`NON_PUBLIC_CIDRS`), so a broad HTTPS
 * rule cannot reach cluster pods, Services, the home LAN, or tailnet hosts.
 * Callers that reach `*.tailnet-1a49.ts.net` over HTTPS add
 * `tailnetHttpsEgressRule()`; callers that can name an in-cluster peer write a
 * pod/namespace rule instead.
 */
export function externalHttpsEgressRule() {
  return {
    to: [publicAddressPeer()],
    ports: [tcp(443)],
  };
}

/** Tailscale CGNAT (`100.64.0.0/10`) range assigned to `*.tailnet-1a49.ts.net`. */
const TAILNET_CIDR = "100.64.0.0/10";

/** Every device on the tailnet (`100.64.0.0/10`), including node InternalIPs. */
export function tailnetPeer() {
  return { ipBlock: { cidr: TAILNET_CIDR } };
}

/**
 * Outbound HTTPS to tailnet hosts (`*.tailnet-1a49.ts.net`, `100.64.0.0/10`).
 *
 * Used only by workloads that intentionally dial tailnet hostnames (such as CI
 * steps or Delivery workers reaching `charts.tailnet-1a49.ts.net` or
 * `ci-cache.tailnet-1a49.ts.net`). Keeps RFC 1918 cluster and LAN ranges closed.
 */
export function tailnetHttpsEgressRule() {
  return {
    to: [tailnetPeer()],
    ports: [tcp(443)],
  };
}

/**
 * Discord voice and Go Live RTP media egress to public internet addresses only
 * (excluding RFC 1918 and Tailscale CGNAT): UDP `19294-19344`, where Discord's
 * WebRTC media servers (and the ICE STUN server on 19302) answer, and UDP
 * `50000-65535`, Discord's legacy voice range. Without the low range ICE never
 * connects: the voice gateway joins but no audio or video reaches the channel.
 */
export function discordVoiceRtpEgressRule() {
  return {
    to: [publicAddressPeer()],
    ports: [udp(19_294, 19_344), udp(50_000, 65_535)],
  };
}

/**
 * The private and shared address ranges: RFC 1918 and the RFC 6598 CGNAT
 * range Tailscale assigns. Excluding them from `0.0.0.0/0` leaves the public
 * internet, so a broad rule cannot reach the LAN, the tailnet or the pod and
 * Service networks.
 */
const NON_PUBLIC_CIDRS = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
] as const;

/** Every public address: the internet, without the LAN, tailnet or cluster. */
export function publicAddressPeer() {
  return { ipBlock: { cidr: "0.0.0.0/0", except: [...NON_PUBLIC_CIDRS] } };
}

/**
 * Outbound HTTPS and plain HTTP to any public address.
 *
 * For a workload whose destinations follow its inputs rather than this
 * source, such as a build fetching what a Dockerfile names. Plain HTTP is
 * included because package mirrors and arbitrary links still serve it. The
 * private ranges stay closed, so a cluster peer still needs its own rule.
 */
export function publicWebEgressRule() {
  return { to: [publicAddressPeer()], ports: [tcp(443), tcp(80)] };
}

/** The two control-plane addresses the `kubernetes` Service can advertise. */
export const KUBERNETES_API_ENDPOINT = {
  cidrs: [`${PROD_NODE_INTERNAL_IP}/32`, `${PROD_NODE_LAN_IP}/32`],
  port: 6443,
} as const;

/**
 * The Kubernetes API server, as a pod's connection to the `kubernetes`
 * Service looks after DNAT.
 *
 * NetworkPolicy is evaluated against the translated destination, which is the
 * address the API server advertises in the `kubernetes` Endpoints. The
 * host-network API server can advertise either of torvalds' node addresses
 * across restarts, so allow both exact addresses from the node registry.
 */
export function kubernetesApiEgressRule() {
  return {
    to: KUBERNETES_API_ENDPOINT.cidrs.map((cidr) => ({ ipBlock: { cidr } })),
    ports: [tcp(KUBERNETES_API_ENDPOINT.port)],
  };
}

/** Talos's machine API (apid), which talosctl dials. */
export const TALOS_API_PORT = 50_000;

/**
 * The Talos machine API on the production node, for a pod that runs talosctl.
 *
 * The talosconfig projected into such pods names one endpoint, torvalds'
 * Tailscale hostname, which resolves to `PROD_NODE_INTERNAL_IP`. apid on that
 * endpoint proxies requests for other nodes, so this one address is the only
 * destination talosctl dials.
 */
export function talosApiEgressRule() {
  return {
    to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
    ports: [tcp(TALOS_API_PORT)],
  };
}

/**
 * The Talos machine API on the CI node, for the post-quantum key-exchange
 * probe, which only completes a TLS handshake with it. talosctl never dials
 * this address: it reaches liskov through the production node's proxy.
 */
export function talosCiNodeApiProbeEgressRule() {
  return {
    to: [{ ipBlock: { cidr: `${CI_NODE_INTERNAL_IP}/32` } }],
    ports: [tcp(TALOS_API_PORT)],
  };
}

/**
 * Home Assistant, as a pod's connection to `home-homeassistant-service.home`
 * looks after DNAT.
 *
 * `homeassistant` runs with `hostNetwork: true` on the production node, so its
 * Service Endpoints advertise `PROD_NODE_INTERNAL_IP:8123` rather than a pod
 * network IP selectable by `nsPeer("home")`.
 */
export function homeAssistantEgressRule() {
  return {
    to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
    ports: [tcp(8123)],
  };
}

/**
 * Scrypted, as a pod's connection to `scrypted.home` looks after DNAT.
 *
 * `scrypted` runs with `hostNetwork: true` on the production node, so its
 * Service Endpoints advertise `PROD_NODE_INTERNAL_IP:11080` rather than a pod
 * network IP selectable by `nsPeer("home")`.
 */
export function scryptedEgressRule() {
  return {
    to: [{ ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } }],
    ports: [tcp(11_080)],
  };
}

/**
 * Metrics scraped by the Prometheus server from explicitly named workload
 * ports, selected by its pod labels so sibling pods in `prometheus` are not
 * admitted.
 */
export function prometheusIngressRule(ports: readonly number[]) {
  return {
    from: [prometheusServerPeer()],
    ports: ports.map((port) => tcp(port)),
  };
}

/** Flannel pod-bridge and VTEP host addresses on `torvalds`. */
const CONTROL_PLANE_BRIDGE_CIDRS = ["10.244.2.1/32", "10.244.2.0/32"] as const;

/** Flannel pod-bridge and VTEP host addresses on `liskov`. */
const CI_NODE_BRIDGE_CIDRS = ["10.244.4.1/32", "10.244.4.0/32"] as const;

/**
 * The control-plane node (`torvalds`) addresses that host-network processes
 * such as `kube-apiserver` use when calling pod-network webhooks and
 * aggregated APIServices: the local pod bridge (`10.244.2.1`), the flannel
 * VTEP (`10.244.2.0`), the node's Tailscale InternalIP, and its LAN address.
 */
const CONTROL_PLANE_HOST_CIDRS = [
  ...CONTROL_PLANE_BRIDGE_CIDRS,
  `${PROD_NODE_INTERNAL_IP}/32`,
  `${PROD_NODE_LAN_IP}/32`,
] as const;

/**
 * All cluster nodes' host-network source addresses (`torvalds` and `liskov`),
 * for host-network daemons (such as OpenEBS ZFS node agents streaming ZFS
 * snapshots to Velero) that connect into pod-network services.
 */
const CLUSTER_NODE_HOST_CIDRS = [
  ...CONTROL_PLANE_HOST_CIDRS,
  ...CI_NODE_BRIDGE_CIDRS,
  `${CI_NODE_INTERNAL_IP}/32`,
] as const;

/**
 * Flannel pod-bridge and VTEP addresses on every cluster node (`torvalds` and
 * `liskov`), used by Tailscale proxy pods for direct WireGuard tunnels to node
 * daemons that advertise their local bridge address (`10.244.2.1`, etc.).
 */
export function clusterNodeBridgePeers() {
  return [...CONTROL_PLANE_BRIDGE_CIDRS, ...CI_NODE_BRIDGE_CIDRS].map(
    (cidr) => ({ ipBlock: { cidr } }),
  );
}

/**
 * Ingress from the control-plane host network (`kube-apiserver` calling
 * admission webhooks and aggregated APIServices on pod ports).
 */
export function controlPlaneIngressRule(ports: readonly number[]) {
  return {
    from: CONTROL_PLANE_HOST_CIDRS.map((cidr) => ({ ipBlock: { cidr } })),
    ports: ports.map((port) => tcp(port)),
  };
}

/**
 * Ingress from host-network daemons running on any cluster node (`torvalds`
 * or `liskov`) on explicitly named pod ports.
 */
export function clusterNodesIngressRule(ports: readonly number[]) {
  return {
    from: CLUSTER_NODE_HOST_CIDRS.map((cidr) => ({ ipBlock: { cidr } })),
    ports: ports.map((port) => tcp(port)),
  };
}

/**
 * Egress rules for Prometheus scraping host-network node targets (`torvalds`
 * and `liskov`): node-exporter (9100), kubelet/cAdvisor (10250),
 * kube-network-policies (9080), plus torvalds-only etcd (2381) and Home
 * Assistant (8123).
 */
export function prometheusHostScrapeEgressRules() {
  return [
    {
      to: [
        { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
        { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
        { ipBlock: { cidr: `${CI_NODE_INTERNAL_IP}/32` } },
      ],
      ports: [tcp(9100), tcp(10_250), tcp(9080)],
    },
    {
      to: [
        { ipBlock: { cidr: `${PROD_NODE_INTERNAL_IP}/32` } },
        { ipBlock: { cidr: `${PROD_NODE_LAN_IP}/32` } },
      ],
      ports: [tcp(2381), tcp(8123)],
    },
  ];
}

/** The Pyroscope all-in-one StatefulSet pods in `pyroscope`. */
export function pyroscopePeer() {
  return {
    ...nsPeer("pyroscope"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "pyroscope",
        "app.kubernetes.io/instance": "pyroscope",
        "app.kubernetes.io/component": "all",
      },
    },
  };
}

/** The Tempo StatefulSet pods in `tempo`. */
export function tempoPeer() {
  return {
    ...nsPeer("tempo"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "tempo",
        "app.kubernetes.io/instance": "tempo",
      },
    },
  };
}

/** The Loki single-binary pods in `loki`. */
export function lokiSingleBinaryPeer() {
  return {
    ...nsPeer("loki"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "loki",
        "app.kubernetes.io/component": "single-binary",
      },
    },
  };
}

/** The prometheus-adapter pods in `prometheus`. */
export function prometheusAdapterPeer() {
  return {
    ...nsPeer("prometheus"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "prometheus-adapter",
        "app.kubernetes.io/instance": "prometheus-adapter",
      },
    },
  };
}

/** The grafana-image-renderer pods in `prometheus`. */
export function grafanaImageRendererPeer() {
  return {
    ...nsPeer("prometheus"),
    podSelector: {
      matchLabels: {
        "app.kubernetes.io/name": "grafana-image-renderer",
        "app.kubernetes.io/instance": "prometheus",
      },
    },
  };
}

/** The SeaweedFS pods for one upstream component (`master`, `volume`, `filer`, `s3`). */
export function seaweedfsComponentLabels(
  component: "master" | "volume" | "filer" | "s3",
) {
  return {
    "app.kubernetes.io/name": "seaweedfs",
    "app.kubernetes.io/component": component,
  };
}
