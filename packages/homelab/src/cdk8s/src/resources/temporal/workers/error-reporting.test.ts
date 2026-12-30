import { App } from "cdk8s";
import { describe, expect, it } from "vitest";
import { createTemporalWorkersChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/temporal-workers.ts";
import { createDeliveryControlPlaneChart } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/platform/delivery-control-plane.ts";
import { REPORTING_WORKER_COMPONENTS } from "./error-reporting.ts";

describe("Temporal Errors routing", () => {
  it("configures workers and blocks sandbox providers from the Errors port", () => {
    const app = new App();
    const chart = createTemporalWorkersChart(app);
    const resources = chart.toJson();
    const serialized = JSON.stringify(resources);
    expect(serialized).toContain("ERRORS_DSN");
    expect(serialized).toContain("BUGSINK_DSN");
    expect(serialized).toContain(
      "errors-ingest.errors.svc.cluster.local:7371/12",
    );
    const policy = resources.find(
      (r) =>
        r.kind === "NetworkPolicy" &&
        r.metadata?.name?.includes("temporal-errors-egress"),
    );
    expect(policy).toBeDefined();
    const encoded = JSON.stringify(policy);
    expect(encoded).toContain("7371");
    for (const component of REPORTING_WORKER_COMPONENTS) {
      expect(encoded).toContain(component);
      const deployment = resources.find(
        (r) =>
          r.kind === "Deployment" &&
          JSON.stringify(r).includes(`"component":"${component}"`),
      );
      expect(deployment).toBeDefined();
      const source = JSON.stringify(deployment);
      expect(source).toContain(
        "errors-ingest.errors.svc.cluster.local:7371/12",
      );
      expect(source.match(/"name":"ERRORS_DSN"/g)).toHaveLength(1);
      expect(source.match(/"name":"BUGSINK_DSN"/g)).toHaveLength(1);
    }
    for (const component of [
      "agent-worker",
      "promotion-worker",
      "renovate-proposal-worker",
    ]) {
      const deployment = resources.find(
        (r) =>
          r.kind === "Deployment" &&
          JSON.stringify(r).includes(`"component":"${component}"`),
      );
      expect(deployment).toBeDefined();
      const source = JSON.stringify(deployment);
      expect(source).toContain("--uid-owner 1001");
      expect(source).toContain("7233 8080 7371");
      expect(source).toContain(
        "errors-ingest.errors.svc.cluster.local:7371/12",
      );
    }
  });

  it("configures all three Delivery worker roles for Errors", () => {
    const app = new App();
    const chart = createDeliveryControlPlaneChart(app, {
      image: `docker.io/shepherdjerred/delivery@sha256:${"a".repeat(64)}`,
      serviceItemId: "service-item",
      executorItemId: "executor-item",
      argocdItemId: "argo-item",
      workerRegistryItemId: "worker-item",
      platformRegistryItemId: "platform-item",
      platformArgocdItemId: "platform-argo-item",
    });
    const deployments = chart.toJson().filter((r) => r.kind === "Deployment");
    expect(deployments).toHaveLength(3);
    for (const deployment of deployments) {
      expect(JSON.stringify(deployment)).toContain(
        "errors-ingest.errors.svc.cluster.local:7371/12",
      );
    }
    const policies = chart.toJson().filter((r) => r.kind === "NetworkPolicy");
    for (const name of [
      "delivery-worker-network",
      "delivery-platform-worker-network",
      "delivery-workflows-network",
    ]) {
      const policy = policies.find((r) => r.metadata?.name?.includes(name));
      expect(JSON.stringify(policy)).toContain("7371");
    }
  });
});
