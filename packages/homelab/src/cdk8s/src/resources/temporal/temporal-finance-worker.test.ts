import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

function resources() {
  return synthesizeTemporalResources(".test-synth-temporal-finance-worker");
}

describe("Temporal Monarch export isolation boundary", () => {
  test("projects the Monarch session secret and monarch-exports bucket only into temporal-finance-worker", () => {
    const synthesized = resources();
    const { pod, container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-finance-worker",
    );
    expect(pod.metadata.labels["component"]).toBe("finance-worker");
    expect(container.env.map((entry) => entry.name).sort()).toEqual([
      "AWS_ACCESS_KEY_ID",
      "AWS_DEFAULT_REGION",
      "AWS_REGION",
      "AWS_SECRET_ACCESS_KEY",
      "ENVIRONMENT",
      "ERRORS_DSN",
      "FEATURE_FLAGS_MODE",
      "FINANCE_API_URL",
      "FINANCE_INTERNAL_TOKEN",
      "MAILBOX_API_URL",
      "MAILBOX_READ_ONLY_TOKEN",
      "MONARCH_EXPORT_S3_BUCKET",
      "MONARCH_SESSION_FILE",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_SERVICE_NAME",
      "OTLP_ENDPOINT",
      "S3_ENDPOINT",
      "S3_FORCE_PATH_STYLE",
      "S3_REGION",
      "TELEMETRY_ENABLED",
      "TELEMETRY_SERVICE_NAME",
      "TEMPORAL_ADDRESS",
      "TEMPORAL_METRICS_ADDRESS",
      "TEMPORAL_NAMESPACE",
      "TEMPORAL_WORKER_ROLE",
      "TZ",
    ]);
    expect(container.env).toContainEqual({
      name: "MONARCH_EXPORT_S3_BUCKET",
      value: "monarch-exports",
    });
    expect(container.env).toContainEqual({
      name: "MONARCH_SESSION_FILE",
      value: "/run/secrets/monarch/session.json",
    });

    expect(
      JSON.stringify(
        synthesized.filter(
          (resource) =>
            resource.metadata.name !== "temporal-temporal-finance-worker" &&
            resource.metadata.name !== "temporal-monarch-session",
        ),
      ),
    ).not.toContain("temporal-monarch-session");

    const item = findTemporalResource(
      synthesized,
      "OnePasswordItem",
      "temporal-monarch-session",
    );
    expect(
      z.object({ itemPath: z.string() }).parse(item.spec).itemPath,
    ).toMatch(/\/items\/btzud6jj22z6ziecnjzyvpgd44$/u);
  });

  test("allows only metrics, DNS, Temporal, tracing, HTTPS, and SeaweedFS", () => {
    const synthesized = resources();
    const base = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-finance-worker-netpol",
    );
    const baseJson = JSON.stringify(base.spec);
    for (const port of [53, 443, 4318, 7233, 9464, 9465]) {
      expect(baseJson).toContain(String(port));
    }
    const seaweed = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-workers-seaweedfs-netpol",
    );
    expect(JSON.stringify(seaweed.spec)).toContain("finance-worker");

    const financeNetpol = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-finance-services-netpol",
    );
    const financeNetpolJson = JSON.stringify(financeNetpol.spec);
    expect(financeNetpolJson).toContain("7495");
    expect(financeNetpolJson).toContain("7496");

    const flags = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-workers-flags-egress",
    );
    expect(JSON.stringify(flags.spec)).not.toContain("finance-worker");

    const llm = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-workers-llm-gateway-egress",
    );
    expect(JSON.stringify(llm.spec)).not.toContain("finance-worker");
  });

  test("keeps the old worker connected until it is removed", () => {
    const policies = resources()
      .filter((resource) => resource.kind === "NetworkPolicy")
      .map((resource) => ({
        name: resource.metadata.name,
        spec: JSON.stringify(resource.spec),
      }));
    const naming = (component: string) =>
      policies
        .filter(({ spec }) => spec.includes(`"${component}"`))
        .map(({ name }) => name);
    // The old deployment keeps its own two policies in the cluster.
    const own = new Set([
      "temporal-finance-worker-netpol",
      "temporal-finance-services-netpol",
    ]);
    const shared = naming("finance-worker").filter((name) => !own.has(name));
    expect(shared).toContain("temporal-server-netpol");
    expect(naming("monarch-worker")).toEqual(shared);
  });
});
