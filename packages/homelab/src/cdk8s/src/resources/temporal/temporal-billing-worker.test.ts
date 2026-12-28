import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  findTemporalWorkerContainer,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

function resources() {
  return synthesizeTemporalResources(".test-synth-temporal-billing-worker");
}

describe("Temporal LLM billing boundary", () => {
  test("projects the dedicated admin credential only into the billing worker", () => {
    const synthesized = resources();
    const { pod, container } = findTemporalWorkerContainer(
      synthesized,
      "temporal-temporal-billing-worker",
    );
    expect(pod.metadata.labels["component"]).toBe("billing-worker");
    expect(container.env.map((entry) => entry.name).sort()).toEqual([
      "AIRVPN_API_KEY",
      "ANTHROPIC_ADMIN_API_KEY",
      "ANTI_CAPTCHA_API_KEY",
      "BUGSINK_DSN",
      "ENVIRONMENT",
      "FEATURE_FLAGS_MODE",
      "LLM_GATEWAY_BILLING_INGEST_TOKEN",
      "LLM_GATEWAY_URL",
      "OPENAI_ADMIN_KEY",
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
    expect(container.env).toContainEqual({
      name: "ANTI_CAPTCHA_API_KEY",
      valueFrom: {
        secretKeyRef: {
          key: "credential",
          name: "temporal-billing-anti-captcha",
        },
      },
    });
    expect(container.env).toContainEqual({
      name: "AIRVPN_API_KEY",
      valueFrom: {
        secretKeyRef: {
          key: "API_KEY",
          name: "temporal-billing-airvpn",
        },
      },
    });
    expect(container.env).toContainEqual({
      name: "OPENAI_ADMIN_KEY",
      valueFrom: {
        secretKeyRef: {
          key: "OPENAI_ADMIN_KEY",
          name: "temporal-openai-usage-monitor",
        },
      },
    });
    expect(container.env).toContainEqual({
      name: "LLM_GATEWAY_BILLING_INGEST_TOKEN",
      valueFrom: {
        secretKeyRef: {
          key: "LLM_GATEWAY_BILLING_INGEST_TOKEN",
          name: "temporal-workers-temporal-llm-gateway-billing-ingest-1p",
        },
      },
    });
    expect(
      JSON.stringify(
        synthesized.filter(
          (resource) =>
            resource.metadata.name !== "temporal-temporal-billing-worker",
        ),
      ),
    ).not.toContain("OPENAI_ADMIN_KEY");
    expect(
      JSON.stringify(
        synthesized.filter(
          (resource) =>
            resource.metadata.name !== "temporal-temporal-billing-worker",
        ),
      ),
    ).not.toContain("LLM_GATEWAY_BILLING_INGEST_TOKEN");

    const item = findTemporalResource(
      synthesized,
      "OnePasswordItem",
      "temporal-openai-usage-monitor",
    );
    expect(
      z.object({ itemPath: z.string() }).parse(item.spec).itemPath,
    ).toMatch(/\/items\/openai-usage-monitor$/u);
  });

  test("allows metrics, DNS, Temporal, tracing, HTTPS, and gateway billing ingestion", () => {
    const synthesized = resources();
    const base = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-billing-worker-netpol",
    );
    const baseJson = JSON.stringify(base.spec);
    for (const port of [53, 443, 4318, 7233, 9464, 9465]) {
      expect(baseJson).toContain(String(port));
    }
    const gateway = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-workers-llm-gateway-egress",
    );
    expect(JSON.stringify(gateway.spec)).toContain('"billing-worker"');
    expect(
      synthesized.some(
        (resource) =>
          resource.metadata?.name === "temporal-billing-alertmanager-netpol",
      ),
    ).toBe(false);
    const flags = findTemporalResource(
      synthesized,
      "NetworkPolicy",
      "temporal-workers-flags-egress",
    );
    expect(JSON.stringify(flags.spec)).not.toContain("billing-worker");
  });
});
