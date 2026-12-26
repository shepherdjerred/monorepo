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
export const WORKLOADS_WITHOUT_EGRESS_POLICY: ReadonlySet<string> = new Set();

/**
 * Argo Application namespaces whose pods come from an upstream chart and that
 * this repository gives no Ingress NetworkPolicy.
 */
export const UPSTREAM_NAMESPACES_WITHOUT_INGRESS_POLICY: ReadonlySet<string> =
  new Set();

/** As above, for Egress. */
export const UPSTREAM_NAMESPACES_WITHOUT_EGRESS_POLICY: ReadonlySet<string> =
  new Set();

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
    // Mounts tmpfs and creates a ZFS pool: privileged, which Kubernetes only
    // accepts with privilege escalation allowed.
    "node-tuning/ci-ram-pool/ci-ram-pool",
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

/**
 * Long-running containers of a first-party image that are not told to send
 * traces to the collector (`<namespace>/<workload>/<container>`), each with
 * the reason. Tracked in AI-2130. To remove one, make its entry point start
 * tracing first: the environment alone sends nothing. Then give the container
 * `otelEnv()` and its policy `otlpEgress()`, and name the entry point in
 * `TRACE_ENTRY_POINTS`, which is checked against the code. A workspace no
 * container of which exports is also on `OTEL_MISSING_ENV_ALLOWLIST` in
 * `scripts/checks/platform-conventions/rules.ts`.
 */
export const CONTAINERS_WITHOUT_TRACE_EXPORT: ReadonlyMap<string, string> =
  new Map([
    [
      "artifacts/artifacts/artifacts",
      "The console kit traces it; needs only the environment, egress and an entry point",
    ],
    ["browser/browser/browser", "The service has no tracing code"],
    [
      "feeds/feeds/feeds",
      "The console kit traces it; needs only the environment, egress and an entry point",
    ],
    [
      "glitter-boys-launcher/glitter-boys-launcher-service/glitter-boys-launcher",
      "The service has no tracing code",
    ],
    [
      "media/media-media-api/media-api",
      "Only the media Temporal workers are traced; the API has no tracing code",
    ],
    [
      "scout-beta/scout-beta-scout-workflow-worker-candidate/scout-workflow-worker-candidate",
      "workflow-worker.ts sets up Temporal metrics only; it has no tracing code",
    ],
    [
      "scout-prod/scout-prod-scout-workflow-worker-candidate/scout-workflow-worker-candidate",
      "workflow-worker.ts sets up Temporal metrics only; it has no tracing code",
    ],
    [
      "storm-forum/storm-forum-web/activities",
      "The Forum's Bun activities have no tracing code",
    ],
    ["storm-forum/storm-forum-web/php", "Flarum's PHP has no tracing code"],
    [
      "temporal/temporal-delivery-workflows/temporal-delivery-workflows",
      "Runs only deterministic workflow code; the activity workers it schedules are traced",
    ],
  ]);
