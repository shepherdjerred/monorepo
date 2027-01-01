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
 * Containers that do not drop `ALL` Linux capabilities
 * (`<namespace>/<workload>/<container>`). Remaining entries are privileged
 * host/kernel/buildkit containers, LinuxServer/media/home upstream images,
 * syncthing, Woodpecker server/agents, and the maintenance worker.
 */
export const CONTAINERS_NOT_DROPPING_ALL_CAPABILITIES: ReadonlySet<string> =
  new Set([
    "buildkitd/buildkitd/binfmt",
    "buildkitd/buildkitd/buildkitd",
    "home/home-eufy-security-ws/main",
    "home/home-homeassistant/main",
    "home/home-homeassistant/sync-ha-custom-components",
    "home/home-scrypted/main",
    "home/home-zwave-js-ui/main",
    "media/media-bazarr/configure-subtitle-providers",
    "media/media-bazarr/main",
    "media/media-plex/main",
    "media/media-plex/plex-exporter",
    "media/media-prowlarr/main",
    "media/media-qbittorrent/gluetun",
    "media/media-qbittorrent/qbittorrent",
    "media/media-qbittorrent/qbittorrent-config-seed",
    "media/media-qbittorrent/qbittorrent-exporter",
    "media/media-radarr/main",
    "media/media-sonarr/main",
    "media/media-tautulli/main",
    "node-tuning/ci-ram-pool/ci-ram-pool",
    "node-tuning/cpu-power-cap/cpu-power-cap",
    "prometheus/nvme-metrics-collector/nvme-metrics-collector",
    "prometheus/smartctl-collector/smartctl-collector",
    "prometheus/zfs-snapshots-collector/zfs-snapshots-collector",
    "prometheus/zfs-zpool-collector/zfs-zpool-collector",
    "syncthing/syncthing/main",
    "woodpecker-ci/temporal-maintenance-worker/copy-kometa-config",
    "woodpecker-ci/temporal-maintenance-worker/temporal-maintenance-worker",
    "woodpecker/woodpecker-woodpecker-agent-completion/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-main-ram/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-main/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-maintenance/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-pr-light/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-pr-ram/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-pr/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-review/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-server/woodpecker-server",
  ]);

/**
 * Containers that do not set `runAsNonRoot: true` on themselves or their pod
 * (`<namespace>/<workload>/<container>`). Remaining entries are privileged
 * host/kernel/firewall/buildkit containers, LinuxServer/media/home/stash/syncthing
 * upstream images, Woodpecker server/agents, Scout pods awaiting root-owned
 * `/data` PVC migration, and root Temporal agent/maintenance workers.
 */
export const CONTAINERS_NOT_RUNNING_AS_NON_ROOT: ReadonlySet<string> = new Set([
  "browser/browser/install-browser-firewall",
  "buildkitd/buildkitd/binfmt",
  "buildkitd/buildkitd/buildkitd",
  "home/home-eufy-security-ws/main",
  "home/home-homeassistant/main",
  "home/home-homeassistant/sync-ha-custom-components",
  "home/home-scrypted/main",
  "home/home-zwave-js-ui/main",
  "media/media-bazarr/configure-subtitle-providers",
  "media/media-bazarr/main",
  "media/media-plex/main",
  "media/media-prowlarr/main",
  "media/media-qbittorrent/gluetun",
  "media/media-qbittorrent/qbittorrent",
  "media/media-qbittorrent/qbittorrent-config-seed",
  "media/media-radarr/main",
  "media/media-sonarr/main",
  "media/media-tautulli/main",
  "node-tuning/ci-ram-pool/ci-ram-pool",
  "node-tuning/cpu-power-cap/cpu-power-cap",
  "prometheus/nvme-metrics-collector/nvme-metrics-collector",
  "prometheus/smartctl-collector/smartctl-collector",
  "prometheus/zfs-snapshots-collector/zfs-snapshots-collector",
  "prometheus/zfs-zpool-collector/zfs-zpool-collector",
  "scout-beta/scout-beta-scout-activity-worker/main",
  "scout-beta/scout-beta-scout-backend/main",
  "scout-beta/scout-beta-scout-gateway/main",
  "scout-prod/scout-prod-scout-activity-worker/main",
  "scout-prod/scout-prod-scout-backend/main",
  "scout-prod/scout-prod-scout-gateway/main",
  "stash/stash/configure-auth",
  "stash/stash/stash",
  "syncthing/syncthing/main",
  "temporal/temporal-temporal-promotion-worker/install-provider-firewall",
  "temporal/temporal-temporal-promotion-worker/temporal-promotion-worker",
  "temporal/temporal-temporal-renovate-proposal-worker/install-provider-firewall",
  "temporal/temporal-temporal-renovate-proposal-worker/temporal-renovate-proposal-worker",
  "woodpecker-ci/temporal-maintenance-worker/copy-kometa-config",
  "woodpecker-ci/temporal-maintenance-worker/temporal-maintenance-worker",
  "woodpecker/woodpecker-woodpecker-agent-completion/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-main-ram/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-main/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-maintenance/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-pr-light/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-pr-ram/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-pr/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-agent-review/woodpecker-agent",
  "woodpecker/woodpecker-woodpecker-server/woodpecker-server",
]);

/**
 * Containers that do not set `readOnlyRootFilesystem: true`
 * (`<namespace>/<workload>/<container>`). Remaining entries write to paths
 * outside mounted volumes (Temporal workers, Scout report rendering, Arcade
 * Chromium profiles, Caddy config/storage, privileged host containers,
 * LinuxServer/media/home/syncthing, and Woodpecker server/agents).
 */
export const CONTAINERS_WITHOUT_READ_ONLY_ROOT_FILESYSTEM: ReadonlySet<string> =
  new Set([
    "arcade/arcade/main",
    "buildkitd/buildkitd/binfmt",
    "buildkitd/buildkitd/buildkitd",
    "home/home-eufy-security-ws/main",
    "home/home-homeassistant/main",
    "home/home-scrypted/main",
    "home/home-zwave-js-ui/main",
    "media/media-bazarr/main",
    "media/media-maintainerr/main",
    "media/media-media-files/media-files",
    "media/media-media-network/media-network",
    "media/media-plex/main",
    "media/media-prowlarr/main",
    "media/media-qbittorrent/gluetun",
    "media/media-qbittorrent/qbittorrent",
    "media/media-radarr/main",
    "media/media-seerr/main",
    "media/media-sonarr/main",
    "media/media-streambot/streambot",
    "media/media-tautulli/main",
    "node-tuning/ci-ram-pool/ci-ram-pool",
    "node-tuning/cpu-power-cap/cpu-power-cap",
    "s3-static-sites/s3-static-sites/caddy",
    "scout-beta/scout-beta-scout-activity-worker/main",
    "scout-beta/scout-beta-scout-backend/main",
    "scout-beta/scout-beta-scout-gateway/main",
    "scout-prod/scout-prod-scout-activity-worker/main",
    "scout-prod/scout-prod-scout-backend/main",
    "scout-prod/scout-prod-scout-gateway/main",
    "syncthing/syncthing/main",
    "temporal/temporal-delivery-platform-worker/temporal-delivery-platform-worker",
    "temporal/temporal-delivery-worker/temporal-delivery-worker",
    "temporal/temporal-delivery-workflows/temporal-delivery-workflows",
    "temporal/temporal-namespace-init/namespace-init",
    "temporal/temporal-temporal-billing-worker/temporal-billing-worker",
    "temporal/temporal-temporal-discord-archive-worker/temporal-discord-archive-worker",
    "temporal/temporal-temporal-etcd-backup-worker/temporal-etcd-backup-worker",
    "temporal/temporal-temporal-finance-worker/temporal-finance-worker",
    "temporal/temporal-temporal-gateway/temporal-gateway",
    "temporal/temporal-temporal-glitter-context-worker/temporal-glitter-context-worker",
    "temporal/temporal-temporal-home-worker/temporal-home-worker",
    "temporal/temporal-temporal-infra-worker/temporal-infra-worker",
    "temporal/temporal-temporal-merge-worker/temporal-merge-worker",
    "temporal/temporal-temporal-promotion-worker/temporal-promotion-worker",
    "temporal/temporal-temporal-renovate-proposal-worker/temporal-renovate-proposal-worker",
    "temporal/temporal-temporal-repo-worker/temporal-repo-worker",
    "temporal/temporal-temporal-reports-worker/temporal-reports-worker",
    "temporal/temporal-temporal-scout-worker/temporal-scout-worker",
    "temporal/temporal-temporal-streambot-worker/temporal-streambot-worker",
    "temporal/temporal-temporal-ui/temporal-ui",
    "temporal/temporal-temporal-workflows-candidate/temporal-workflows-candidate",
    "woodpecker-ci/temporal-maintenance-worker/copy-kometa-config",
    "woodpecker-ci/temporal-maintenance-worker/temporal-maintenance-worker",
    "woodpecker/woodpecker-woodpecker-agent-completion/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-main-ram/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-main/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-maintenance/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-pr-light/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-pr-ram/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-pr/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-agent-review/woodpecker-agent",
    "woodpecker/woodpecker-woodpecker-server/woodpecker-server",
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
