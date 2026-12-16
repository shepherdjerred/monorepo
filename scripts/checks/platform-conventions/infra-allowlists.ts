import type { AllowlistEntry } from "./rules.ts";

// ---------------------------------------------------------------------------
// Gate 3 (Flags): Consumers awaiting Wave 5 egress NetworkPolicy (`flagsEgress()`)
// ---------------------------------------------------------------------------
export const FLAGS_MISSING_EGRESS_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/arcade/packages/backend",
    reason:
      "Arcade namespace lacks strict egress NetworkPolicy until WS4 Wave 5 hardening",
    owner: "ws4",
    removalCondition:
      "Add flagsEgress() when Arcade namespace egress NetworkPolicy lands",
  },
  {
    id: "packages/streambot",
    reason:
      "Streambot namespace lacks strict egress NetworkPolicy until WS4 Wave 5 hardening",
    owner: "ws4",
    removalCondition:
      "Add flagsEgress() when Streambot namespace egress NetworkPolicy lands",
  },
];

// ---------------------------------------------------------------------------
// Gate 7 (CDK8s & ArgoCD): Shrinking allowlists for PR 8, PR 11 & PR 12 cleanup
// ---------------------------------------------------------------------------
export const CDK8S_ARGO_AUTOMATED_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/homelab/src/cdk8s/src/resources/argo-applications/apps/mc-sandbox.ts",
    reason:
      "Legacy automated: {} spelling awaiting isolated PR 12 ArgoCD syncPolicy normalization",
    owner: "ws4-pr12",
    removalCondition:
      "Replace automated: {} with canonical syncPolicy in PR 12",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/argo-applications/apps/storm-brain.ts",
    reason:
      "Legacy automated: {} spelling awaiting isolated PR 12 ArgoCD syncPolicy normalization",
    owner: "ws4-pr12",
    removalCondition:
      "Replace automated: {} with canonical syncPolicy in PR 12",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/argo-applications/media/stash.ts",
    reason:
      "Legacy automated: {} spelling awaiting isolated PR 12 ArgoCD syncPolicy normalization",
    owner: "ws4-pr12",
    removalCondition:
      "Replace automated: {} with canonical syncPolicy in PR 12",
  },
];

export const CDK8S_RAW_RECIPE_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/homelab/src/cdk8s/src/cdk8s-charts/platform/golink.ts",
    reason:
      "Golink chart still references raw :delivery-recipe string until PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate golink chart to firstPartyImageRecipe() in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/delivery/activation.ts",
    reason:
      "Delivery activation helper constructs :delivery-recipe string until PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate delivery activation to firstPartyImageRecipe() in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/golink/index.ts",
    reason:
      "Golink workload still references raw :delivery-recipe string until PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate golink workload to firstPartyImageRecipe() in PR 11",
  },
];

export const CDK8S_BESPOKE_DEPLOYMENT_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/homelab/src/cdk8s/src/cdk8s-charts/glitter-boys-launcher.ts",
    reason:
      "Bespoke Deployment pending migration to FirstPartyWebService in PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate glitter-boys-launcher to FirstPartyWebService in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/cdk8s-charts/platform/delivery.ts",
    reason: "Delivery API uses bespoke rollingUpdate + multi-secret Deployment",
    owner: "ws4-pr11",
    removalCondition: "Evaluate FirstPartyWebService adoption in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/arcade-edge.ts",
    reason: "Bespoke arcade-edge Deployment pending migration in PR 11",
    owner: "ws4-pr11",
    removalCondition: "Migrate arcade-edge to FirstPartyWebService in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/frontends/redlib.ts",
    reason:
      "Upstream third-party Redlib container image (not a first-party workload)",
    owner: "homelab",
    removalCondition:
      "Move redlib out of bespoke first-party list if upstream helper adopted",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/s3-static-sites/private.ts",
    reason:
      "Bespoke private Caddy s3proxy Deployment pending migration in PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate s3-static-sites/private to FirstPartyWebService in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/scout/activity-worker.ts",
    reason:
      "Scout multi-role split Deployment pending FirstPartyWorker migration in PR 11",
    owner: "ws4-pr11",
    removalCondition: "Migrate scout workers to FirstPartyWorker in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/scout/gateway.ts",
    reason:
      "Scout gateway Deployment pending FirstPartyWorker migration in PR 11",
    owner: "ws4-pr11",
    removalCondition: "Migrate scout gateway to FirstPartyWorker in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/scout/index.ts",
    reason:
      "Scout backend Deployment pending FirstPartyWebService migration in PR 11",
    owner: "ws4-pr11",
    removalCondition: "Migrate scout backend to FirstPartyWebService in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/scout/workflow-worker.ts",
    reason:
      "Scout workflow worker Deployment pending FirstPartyWorker migration in PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate scout workflow-worker to FirstPartyWorker in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/temporal/server.ts",
    reason: "Upstream Temporal server Deployment",
    owner: "homelab",
    removalCondition: "Keep upstream Temporal server Deployment",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/temporal/ui.ts",
    reason: "Upstream Temporal Web UI Deployment",
    owner: "homelab",
    removalCondition: "Keep upstream Temporal UI Deployment",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/temporal/workers/agent-worker.ts",
    reason: "Temporal agent worker uses dedicated sidecar/volume topology",
    owner: "ws4-pr11",
    removalCondition: "Adopt FirstPartyWorker once sidecar support is unified",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/temporal/workers/domain-worker.ts",
    reason:
      "Shared Temporal domain worker factory builds specialized Deployments",
    owner: "ws4-pr11",
    removalCondition: "Compose FirstPartyWorker inside domain-worker factory",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/temporal/workers/glitter-worker.ts",
    reason: "Temporal glitter worker uses bespoke Deployment pending PR 11",
    owner: "ws4-pr11",
    removalCondition: "Compose FirstPartyWorker inside glitter-worker",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/woodpecker/agent.ts",
    reason: "Upstream Woodpecker CI agent Deployment",
    owner: "homelab",
    removalCondition: "Keep upstream Woodpecker agent Deployment",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/woodpecker/config-extension-workload.ts",
    reason:
      "Woodpecker config-extension Deployment pending FirstPartyWebService migration in PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate woodpecker config-extension to FirstPartyWebService in PR 11",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/woodpecker/index.ts",
    reason: "Upstream Woodpecker CI server Deployment",
    owner: "homelab",
    removalCondition: "Keep upstream Woodpecker server Deployment",
  },
  {
    id: "packages/homelab/src/cdk8s/src/resources/woodpecker/maintenance-worker.ts",
    reason:
      "Woodpecker maintenance worker Deployment pending FirstPartyWorker migration in PR 11",
    owner: "ws4-pr11",
    removalCondition:
      "Migrate woodpecker maintenance-worker to FirstPartyWorker in PR 11",
  },
];

export const CDK8S_NDOTS_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/homelab/src/cdk8s/src/misc/first-party/web-service.ts",
    reason:
      "FirstPartyWebService ndots: 2 pod dnsConfig rolls out in PR 8 (WS4)",
    owner: "ws4-pr8",
    removalCondition: "Remove once FirstPartyWebService sets dnsConfig ndots=2",
  },
  {
    id: "packages/homelab/src/cdk8s/src/misc/first-party/worker.ts",
    reason: "FirstPartyWorker ndots: 2 pod dnsConfig rolls out in PR 8 (WS4)",
    owner: "ws4-pr8",
    removalCondition: "Remove once FirstPartyWorker sets dnsConfig ndots=2",
  },
];

// ---------------------------------------------------------------------------
// Gate 8 (Scheduler): Explicit process-local heartbeats, polls, and watchdogs
// ---------------------------------------------------------------------------
export const SCHEDULER_SET_INTERVAL_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    id: "packages/alert-dashboard/src/dev.ts",
    reason:
      "Local dev harness live-reload/fixture ticker (not deployed in production)",
    owner: "alert-dashboard",
    removalCondition: "Keep dev-only ticker out of production entrypoints",
  },
  {
    id: "packages/alert-dashboard/src/server/index.ts",
    reason:
      "Process-local SSE keepalive/cache gauge heartbeat (durable retention runs in Temporal)",
    owner: "alert-dashboard",
    removalCondition: "Retire only if SSE keepalive moves into console-server",
  },
  {
    id: "packages/delivery/src/server/index.ts",
    reason:
      "Process-local Delivery worker claim heartbeat / stale-lease watchdog",
    owner: "delivery",
    removalCondition:
      "Required while Delivery holds advisory-lock leases in-process",
  },
  {
    id: "packages/discord-plays-mario-kart/packages/backend/src/observability/event-loop-lag.ts",
    reason: "Process-local Bun event-loop lag Prometheus gauge sampler",
    owner: "arcade",
    removalCondition: "Required for in-process event-loop lag telemetry",
  },
  {
    id: "packages/discord-plays-pokemon/packages/backend/src/goal/goal-manager.ts",
    reason: "Active emulator gameplay loop goal progress check timer",
    owner: "arcade",
    removalCondition:
      "Required while interactive emulator session runs in-process",
  },
  {
    id: "packages/golink/src/infrastructure/k8s-discovery.ts",
    reason:
      "Process-local Kubernetes Ingress discovery cache refresh (documented non-durable cache)",
    owner: "golink",
    removalCondition:
      "Replace with K8s watch stream if informer client is adopted",
  },
  {
    id: "packages/media/src/filesystem/media-tools.ts",
    reason:
      "Local media process progress poll for active transcode/copy stream",
    owner: "media",
    removalCondition:
      "Replace with event-driven stream progress if tool output supports it",
  },
  {
    id: "packages/scout-for-lol/packages/backend/src/config/dynamic.ts",
    reason: "Process-local feature-flag / dynamic config refresh poll",
    owner: "scout",
    removalCondition:
      "Retire once Scout reads live config via @shepherdjerred/config",
  },
  {
    id: "packages/scout-for-lol/packages/backend/src/discord/bootstrap.ts",
    reason: "Process-local Discord gateway/presence health heartbeat",
    owner: "scout",
    removalCondition:
      "Required for in-process Discord shard connection monitoring",
  },
  {
    id: "packages/scout-for-lol/packages/backend/src/explore/runs/durable-runs.ts",
    reason: "Process-local explore run lease heartbeat & stale-run watchdog",
    owner: "scout",
    removalCondition:
      "Required while explore runs hold DB-backed worker leases",
  },
  {
    id: "packages/scout-for-lol/packages/backend/src/metrics/index.ts",
    reason: "Process-local Prometheus runtime & cache gauge sampler",
    owner: "scout",
    removalCondition: "Required for in-process metrics gauge updates",
  },
  {
    id: "packages/scout-for-lol/packages/backend/src/scout-client/desktop/coach-voice-routes.ts",
    reason:
      "Process-local SSE keepalive heartbeat for active desktop voice sessions",
    owner: "scout",
    removalCondition:
      "Required to keep active SSE streams alive through ingress",
  },
  {
    id: "packages/scout-for-lol/packages/backend/src/temporal/activity-runtime.ts",
    reason: "Temporal activity heartbeat ticker for Scout backend worker",
    owner: "scout",
    removalCondition: "Required for long-running Temporal activity heartbeats",
  },
  {
    id: "packages/storm-livemap/src/engine/livemap-bridge.ts",
    reason: "Process-local livemap bridge frame/keepalive tick",
    owner: "storm-livemap",
    removalCondition: "Required for live map state push interval",
  },
  {
    id: "packages/streambot/src/config/dynamic.ts",
    reason: "Process-local dynamic config/flag cache refresh timer",
    owner: "streambot",
    removalCondition:
      "Retire once Streambot reads live config directly from @shepherdjerred/config",
  },
  {
    id: "packages/streambot/src/discord/player-card/player-card-manager.ts",
    reason: "Active Discord playback progress bar UI update tick",
    owner: "streambot",
    removalCondition:
      "Required while active Discord player card renders live playback position",
  },
  {
    id: "packages/streambot/src/index.ts",
    reason: "Process-local Discord voice/session watchdog heartbeat",
    owner: "streambot",
    removalCondition: "Required for process-local voice connection liveness",
  },
  {
    id: "packages/streambot/src/observability/gpu-collector.ts",
    reason: "Process-local GPU utilization Prometheus gauge sampler",
    owner: "streambot",
    removalCondition: "Required for local hardware gauge sampling",
  },
  {
    id: "packages/streambot/src/observability/stream-observer.ts",
    reason: "Active stream bitrate/frame observability sampler",
    owner: "streambot",
    removalCondition: "Required for per-session stream health metrics",
  },
  {
    id: "packages/streambot/src/observability/voice-session.ts",
    reason: "Active Discord voice session health gauge sampler",
    owner: "streambot",
    removalCondition: "Required for active voice session metrics",
  },
  {
    id: "packages/streambot/src/session/create-session.ts",
    reason: "Active playback session idle/disconnect timer",
    owner: "streambot",
    removalCondition: "Required for per-guild voice session lifecycle",
  },
  {
    id: "packages/streambot/src/streamer/voice-audio-mixer.ts",
    reason: "20ms PCM audio frame mixer pump for Discord voice playback",
    owner: "streambot",
    removalCondition: "Required real-time audio frame clock",
  },
  {
    id: "packages/streambot/src/web/server/room/room-streams.ts",
    reason: "Process-local SSE keepalive heartbeat for web room listeners",
    owner: "streambot",
    removalCondition:
      "Required to keep Tailscale/Cloudflare SSE connections alive",
  },
  {
    id: "packages/tasknotes-server/src/index.ts",
    reason:
      "Process-local pending voice-note recovery poll (documented in-process poller)",
    owner: "tasknotes",
    removalCondition:
      "Migrate durable voice-note recovery to a Temporal workflow",
  },
];
