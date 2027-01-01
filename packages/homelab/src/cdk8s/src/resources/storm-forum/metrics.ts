import path from "node:path";
import type { Chart } from "cdk8s";
import { Service, type IPodSelector } from "cdk8s-plus-31";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import type { ForumRelease } from "./release-schema.ts";

export const FORUM_METRICS_PORT = 8084;

export function createForumMetrics(chart: Chart, selector: IPodSelector): void {
  new Service(chart, "metrics-service", {
    metadata: {
      name: "storm-forum-metrics",
      labels: { app: "storm-forum-metrics" },
    },
    selector,
    ports: [{ port: FORUM_METRICS_PORT, name: "metrics" }],
  });
  createServiceMonitor(chart, {
    name: "storm-forum",
    port: "metrics",
    path: "/metrics",
    matchLabels: { app: "storm-forum-metrics" },
  });
}

const NGINX_CONFIGURATION = await Bun.file(
  path.resolve(
    import.meta.dirname,
    "../../../../../../storm-forum/runtime/nginx.conf",
  ),
).text();

export function nginxConfiguration(release: ForumRelease): string {
  let config = NGINX_CONFIGURATION;
  config = config.replace(
    "# The chart renders trusted Cloudflare connector addresses, never 0.0.0.0/0.",
    `set_real_ip_from ${release.trustedConnectorCidr};\n  real_ip_header CF-Connecting-IP;`,
  );
  if (release.stage === "beta") {
    config = config.replace(
      "listen 8080;",
      'listen 8080;\n    auth_basic "The Storm private test forum";\n    auth_basic_user_file /etc/storm-forum/staging.htpasswd;',
    );
    config = config
      .replace(
        "location = /nginx-livez {",
        "location = /nginx-livez { auth_basic off;",
      )
      .replace("location = /livez {", "location = /livez { auth_basic off;")
      .replace("location = /readyz {", "location = /readyz { auth_basic off;");
  }
  return config;
}
