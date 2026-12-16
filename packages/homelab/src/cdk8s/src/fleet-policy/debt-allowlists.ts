/**
 * Debt allowlists for the fleet policy tests in this directory and for the
 * upstream-chart backstop in `argocd-helm-render.test.ts`.
 *
 * Each set is the exceptions to one rule as of the day the rule was written:
 * work that is known, deferred, and tracked by being listed here. The tests
 * enforce both directions, like `misc/container-resource-allowlist.ts`: a
 * workload that breaks a rule without being listed fails, and a listed entry
 * that no longer breaks the rule fails until it is deleted. So these lists
 * only shrink. Do not add an entry to make a new workload pass; fix the
 * workload.
 */

/**
 * Synthesized workloads no Ingress NetworkPolicy selects (`<namespace>/<workload>`):
 * every pod in the cluster can connect to them.
 */
export const WORKLOADS_WITHOUT_INGRESS_POLICY: ReadonlySet<string> = new Set();

/**
 * Synthesized workloads no Egress NetworkPolicy selects (`<namespace>/<workload>`):
 * they can connect anywhere.
 */
export const WORKLOADS_WITHOUT_EGRESS_POLICY: ReadonlySet<string> = new Set([
  // Discord Go Live streaming sends voice media over UDP to whichever voice
  // server Discord assigns.
  "arcade/arcade",
  // Plex talks to LAN players and discovery as well as plex.tv and its relays.
  "media/media-plex",
  // gluetun picks an AirVPN server, and its WireGuard endpoint, from its own
  // server list at runtime.
  "media/media-qbittorrent",
  // Discord voice streaming, as for arcade.
  "media/media-streambot",
]);

/**
 * Argo Application namespaces whose pods come from an upstream chart and that
 * this repository gives no Ingress NetworkPolicy. Policies for upstream Helm
 * namespaces are deliberately deferred; they stay listed until that work lands.
 */
export const UPSTREAM_NAMESPACES_WITHOUT_INGRESS_POLICY: ReadonlySet<string> =
  new Set([
    "1password",
    "alloy",
    "alloy-gateway",
    "argocd",
    "cert-manager",
    "cloudflare-operator-system",
    "cloudflare-tunnel",
    "intel-device-plugin-operator",
    "kueue-system",
    "loki",
    "mc-router",
    "mc-sandbox",
    "node-feature-discovery",
    "openebs",
    "postgres-operator",
    "promtail",
    "pyroscope",
    "tailscale",
    "tempo",
    "velero",
  ]);

/** As above, for Egress. */
export const UPSTREAM_NAMESPACES_WITHOUT_EGRESS_POLICY: ReadonlySet<string> =
  new Set([
    "1password",
    "alloy",
    "alloy-gateway",
    "argocd",
    "cert-manager",
    "cloudflare-operator-system",
    "cloudflare-tunnel",
    "intel-device-plugin-operator",
    "kueue-system",
    "loki",
    "mc-router",
    "mc-sandbox",
    "node-feature-discovery",
    "openebs",
    "postgres-operator",
    "promtail",
    "pyroscope",
    "tailscale",
    "tempo",
    "velero",
  ]);

/**
 * Long-running containers that declare a port but have neither a readiness nor
 * a startup probe (`<namespace>/<workload>/<container>`).
 */
export const PORT_CONTAINERS_WITHOUT_PROBE: ReadonlySet<string> = new Set();

/**
 * Workloads behind a Service in which no container has a readiness or startup
 * probe (`<namespace>/<workload>`).
 */
export const SERVED_WORKLOADS_WITHOUT_PROBE: ReadonlySet<string> = new Set();

/**
 * Containers that do not set `allowPrivilegeEscalation: false`
 * (`<namespace>/<workload>/<container>`). Each is privileged by design (host
 * device, kernel or firewall access).
 */
export const CONTAINERS_ALLOWING_PRIVILEGE_ESCALATION: ReadonlySet<string> =
  new Set([
    "buildkitd/buildkitd/binfmt",
    "buildkitd/buildkitd/buildkitd",
    "home/home-zwave-js-ui/main",
    "media/media-qbittorrent/gluetun",
    "node-tuning/cpu-power-cap/cpu-power-cap",
    "prometheus/nvme-metrics-collector/nvme-metrics-collector",
    "prometheus/smartctl-collector/smartctl-collector",
    "prometheus/zfs-snapshots-collector/zfs-snapshots-collector",
    "prometheus/zfs-zpool-collector/zfs-zpool-collector",
  ]);

/**
 * Containers with no seccomp profile from their own or their pod's security
 * context (`<namespace>/<workload>/<container>`). Only genuinely privileged
 * containers (host device, kernel, buildkit, or VPN access) remain here.
 */
export const CONTAINERS_WITHOUT_SECCOMP: ReadonlySet<string> = new Set([
  "buildkitd/buildkitd/binfmt",
  "buildkitd/buildkitd/buildkitd",
  "home/home-zwave-js-ui/main",
  "media/media-qbittorrent/gluetun",
  "node-tuning/cpu-power-cap/cpu-power-cap",
  "prometheus/nvme-metrics-collector/nvme-metrics-collector",
  "prometheus/smartctl-collector/smartctl-collector",
  "prometheus/zfs-snapshots-collector/zfs-snapshots-collector",
  "prometheus/zfs-zpool-collector/zfs-zpool-collector",
]);

/**
 * Registered probe ports a NetworkPolicy closes to one of the peers that
 * connect to them (`<namespace>/<service>:<port> from <source namespace>`):
 * blackbox-exporter in `prometheus`, the Tailscale proxy in `tailscale`, or
 * cloudflared in `cloudflare-operator-system`.
 */
export const PROBE_PORTS_NOT_ADMITTED: ReadonlySet<string> = new Set();

/**
 * Egress rules naming pods, of another namespace or the policy's own, whose
 * Ingress policy does not admit the rule's pods on the port
 * (`<namespace>/<policy> -> <peer>:<port>`).
 */
export const UNRECIPROCATED_EGRESS_RULES: ReadonlySet<string> = new Set();

/**
 * Ingress rules naming pods, of another namespace or the policy's own, whose
 * Egress policy does not let them reach the rule's pods on the port
 * (`<namespace>/<policy> <- <peer>:<port>`).
 */
export const UNRECIPROCATED_INGRESS_RULES: ReadonlySet<string> = new Set();

/**
 * Containers of upstream Helm charts, rendered with our values, that declare
 * no CPU or no memory request (`<application>/<workload>/<container>`).
 * Enforced by `argocd-helm-render.test.ts`, which renders the charts as
 * ArgoCD does.
 */
export const UPSTREAM_CONTAINERS_WITHOUT_REQUESTS: ReadonlySet<string> =
  new Set();
