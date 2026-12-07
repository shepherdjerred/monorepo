import type { Chart } from "cdk8s";
import type { IPodSelector, ISecret } from "cdk8s-plus-31";
import { EnvValue, Service } from "cdk8s-plus-31";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";

export function createTemporalWorkerGithubWebhookService(
  chart: Chart,
  selector: IPodSelector,
) {
  // Service + Cloudflare Tunnel binding for the GitHub webhook receiver
  // (Hono server on :9466). Public URL: https://pr-bot.sjer.red — register
  // this URL with the GitHub repo webhook (events: pull_request).
  const webhookService = new Service(
    chart,
    "temporal-worker-gh-webhook-service",
    {
      metadata: {
        name: "temporal-worker-gh-webhook",
        labels: { app: "temporal-worker-gh-webhook" },
      },
      selector,
      ports: [{ name: "gh-webhook", port: 9466, targetPort: 9466 }],
    },
  );

  createCloudflareTunnelBinding(chart, "temporal-worker-gh-webhook-cf-tunnel", {
    name: "temporal-temporal-worker-gh-webhook-cf-tunnel",
    serviceName: webhookService.name,
    port: 9466,
    // POST-only webhook receiver: GET / would 404/405 even when healthy, so
    // the in-cluster probe just checks the port accepts a connection. The
    // public probe, however, must verify the origin end-to-end — a bare
    // tcp_connect to fqdn:443 only proves Cloudflare's edge is up, staying
    // green even if the tunnel or origin is down. The Hono server exposes
    // GET /healthz -> 200, so probe that through Cloudflare instead.
    probeModule: "tcp_connect",
    publicProbeModule: "http_2xx",
    publicProbePath: "/healthz",
  });
}

export function createAgentTaskApiService(
  chart: Chart,
  selector: IPodSelector,
) {
  const agentTaskService = new Service(
    chart,
    "temporal-worker-agent-task-service",
    {
      metadata: {
        name: "temporal-worker-agent-tasks",
        labels: { app: "temporal-worker-agent-tasks" },
      },
      selector,
      ports: [{ name: "agent-tasks", port: 9467, targetPort: 9467 }],
    },
  );

  createCloudflareTunnelBinding(chart, "temporal-worker-agent-task-cf-tunnel", {
    name: "temporal-temporal-worker-agent-task-cf-tunnel",
    serviceName: agentTaskService.name,
    port: 9467,
    // POST-only receiver — see the gh-webhook probe comment above. The Hono
    // server exposes GET /healthz -> 200, so the public probe checks the
    // origin end-to-end through Cloudflare rather than stopping at the edge.
    probeModule: "tcp_connect",
    publicProbeModule: "http_2xx",
    publicProbePath: "/healthz",
  });
}

export function createSleepWebhookService(
  chart: Chart,
  selector: IPodSelector,
) {
  const sleepWebhookService = new Service(
    chart,
    "temporal-worker-sleep-webhook-service",
    {
      metadata: {
        name: "temporal-worker-sleep-webhook",
        labels: { app: "temporal-worker-sleep-webhook" },
      },
      selector,
      ports: [{ name: "sleep-webhook", port: 9469, targetPort: 9469 }],
    },
  );

  createCloudflareTunnelBinding(
    chart,
    "temporal-worker-sleep-webhook-cf-tunnel",
    {
      name: "temporal-temporal-worker-sleep-webhook-cf-tunnel",
      serviceName: sleepWebhookService.name,
      port: 9469,
      probeModule: "tcp_connect",
      publicProbeModule: "http_2xx",
      publicProbePath: "/healthz",
    },
  );
}

export function sleepWebhookEnv(secret: ISecret): Record<string, EnvValue> {
  return {
    SLEEP_WEBHOOK_PORT: EnvValue.fromValue("9469"),
    SLEEP_WEBHOOK_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "SLEEP_WEBHOOK_TOKEN",
    }),
  };
}

export function createXcodeCloudWebhookService(
  chart: Chart,
  selector: IPodSelector,
) {
  // Service + Cloudflare Tunnel binding for the Xcode Cloud webhook receiver
  // (Hono server on :9468). Public URL: https://xcode-cloud-webhook.sjer.red —
  // register this URL (with the secret token path) in App Store Connect →
  // Xcode Cloud → Settings → Webhooks. The receiver translates iOS
  // build-failure webhooks into Alertmanager alerts.
  const webhookService = new Service(
    chart,
    "temporal-worker-xcode-cloud-webhook-service",
    {
      metadata: {
        name: "temporal-worker-xcode-cloud-webhook",
        labels: { app: "temporal-worker-xcode-cloud-webhook" },
      },
      selector,
      ports: [{ name: "xc-webhook", port: 9468, targetPort: 9468 }],
    },
  );

  createCloudflareTunnelBinding(
    chart,
    "temporal-worker-xcode-cloud-webhook-cf-tunnel",
    {
      name: "temporal-temporal-worker-xcode-cloud-webhook-cf-tunnel",
      serviceName: webhookService.name,
      port: 9468,
      // POST-only receiver — see the gh-webhook probe comment above. The Hono
      // server exposes GET /healthz -> 200, so the public probe checks the
      // origin end-to-end through Cloudflare rather than stopping at the edge.
      probeModule: "tcp_connect",
      publicProbeModule: "http_2xx",
      publicProbePath: "/healthz",
    },
  );
}
