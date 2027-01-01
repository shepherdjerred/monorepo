import { describe, expect, test } from "vitest";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

function resources() {
  return synthesizeTemporalResources(".test-synth-temporal-finance-worker");
}

describe("Temporal finance worker", () => {
  test("holds the Finance and Mailbox tokens, and no storage credential", () => {
    const synthesized = resources();
    const { pod, container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-finance-worker",
    );
    expect(pod.metadata.labels["component"]).toBe("finance-worker");
    expect(container.env.map((entry) => entry.name).sort()).toEqual([
      "ENVIRONMENT",
      "ERRORS_DSN",
      "FEATURE_FLAGS_MODE",
      "FINANCE_API_URL",
      "FINANCE_INTERNAL_TOKEN",
      "MAILBOX_API_URL",
      "MAILBOX_READ_ONLY_TOKEN",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "OTEL_SERVICE_NAME",
      "OTLP_ENDPOINT",
      "TELEMETRY_ENABLED",
      "TELEMETRY_SERVICE_NAME",
      "TEMPORAL_ADDRESS",
      "TEMPORAL_METRICS_ADDRESS",
      "TEMPORAL_NAMESPACE",
      "TEMPORAL_WORKER_ROLE",
      "TZ",
    ]);
  });

  test("allows only metrics, DNS, Temporal, tracing, HTTPS, Finance and Mailbox", () => {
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
    expect(JSON.stringify(seaweed.spec)).not.toContain("finance-worker");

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
});
