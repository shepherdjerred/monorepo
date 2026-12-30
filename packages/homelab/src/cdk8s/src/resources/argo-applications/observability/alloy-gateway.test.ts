import { describe, expect, it } from "vitest";
import { App, Chart } from "cdk8s";
import { parseAllDocuments } from "yaml";
import { z } from "zod";
import { createAlloyApp } from "./alloy.ts";
import {
  ALLOY_GATEWAY_CONFIG,
  createAlloyGatewayApp,
} from "./alloy-gateway.ts";

const PortSchema = z.looseObject({ name: z.string(), port: z.number() });
const EnvSchema = z.looseObject({ name: z.string() });

const ImageValuesSchema = z.object({
  tag: z.string(),
  digest: z.string(),
});

const ApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.literal("alloy-gateway") }),
  spec: z.object({
    source: z.object({
      helm: z.object({
        valuesObject: z.object({
          image: ImageValuesSchema,
          alloy: z.object({
            extraPorts: z.array(PortSchema),
            extraEnv: z.array(EnvSchema),
          }),
        }),
      }),
    }),
  }),
});

const AlloyImageApplicationSchema = z.object({
  kind: z.literal("Application"),
  metadata: z.object({ name: z.enum(["alloy", "alloy-gateway"]) }),
  spec: z.object({
    source: z.object({
      helm: z.object({
        valuesObject: z.object({
          image: ImageValuesSchema,
        }),
      }),
    }),
  }),
});

const OnePasswordItemSchema = z.object({
  kind: z.literal("OnePasswordItem"),
  metadata: z.object({ name: z.string(), namespace: z.string() }),
});

const IngressSchema = z.object({
  kind: z.literal("Ingress"),
  metadata: z.object({ namespace: z.string() }),
  spec: z.object({
    ingressClassName: z.literal("tailscale"),
    defaultBackend: z.object({
      service: z.object({
        name: z.string(),
        port: z.object({ number: z.number() }),
      }),
    }),
    tls: z.array(z.object({ hosts: z.array(z.string()) })),
  }),
});

function synth(): unknown[] {
  const app = new App();
  const chart = new Chart(app, "test");
  createAlloyGatewayApp(chart);
  return parseAllDocuments(app.synthYaml()).map(
    (document) => document.toJS() as unknown,
  );
}

function block(name: string): string {
  const start = ALLOY_GATEWAY_CONFIG.indexOf(name);
  if (start === -1) {
    throw new Error(`River config has no ${name}`);
  }
  const end = ALLOY_GATEWAY_CONFIG.indexOf("\n}\n", start);
  return ALLOY_GATEWAY_CONFIG.slice(start, end);
}

describe("Alloy gateway tailnet metrics receiver", () => {
  it("routes the metrics-only receiver through the allowlist into Prometheus", () => {
    const receiver = block('otelcol.receiver.otlp "tailnet_metrics"');
    expect(receiver).toContain('endpoint = "0.0.0.0:4319"');
    expect(receiver).toContain(
      "metrics = [otelcol.processor.filter.tailnet_metrics.input]",
    );
    expect(receiver).not.toMatch(/traces|logs/);

    const filter = block('otelcol.processor.filter "tailnet_metrics"');
    expect(filter).toContain('"true"');
    expect(ALLOY_GATEWAY_CONFIG).not.toContain("justin_");
    expect(ALLOY_GATEWAY_CONFIG).not.toContain("ai_usage_");
    expect(ALLOY_GATEWAY_CONFIG).not.toContain("ai_subscription_");
    expect(ALLOY_GATEWAY_CONFIG).not.toContain("llm_external_");
    expect(filter).toContain(
      "metrics = [otelcol.processor.batch.tailnet_metrics.input]",
    );

    const exporter = block('otelcol.exporter.prometheus "tailnet"');
    expect(exporter).toMatch(/add_metric_suffixes\s+= false/);
    expect(exporter).toMatch(/include_target_info\s+= false/);
    expect(exporter).toContain("prometheus.remote_write.cluster.receiver");

    expect(block('prometheus.remote_write "cluster"')).toContain(
      'url = "http://prometheus-kube-prometheus-prometheus.prometheus:9090/api/v1/write"',
    );
    expect(block('prometheus.remote_write "cluster"')).toContain(
      'credentials = sys.env("PROMETHEUS_WRITE_TOKEN")',
    );
  });

  it("keeps the trace receiver on 4318 and never feeds it metrics", () => {
    const gateway = block('otelcol.receiver.otlp "gateway"');
    expect(gateway).toContain('endpoint = "0.0.0.0:4318"');
    expect(gateway).toContain('max_request_body_size = "64MiB"');
    expect(gateway).not.toContain("metrics =");
  });

  it("publishes only 4319 on the tailnet, as otlp-metrics", () => {
    const documents = synth();
    const ingresses = documents
      .map((document) => IngressSchema.safeParse(document))
      .flatMap((result) => (result.success ? [result.data] : []));
    expect(ingresses).toHaveLength(1);
    const [ingress] = ingresses;
    expect(ingress?.metadata.namespace).toBe("alloy-gateway");
    expect(ingress?.spec.defaultBackend.service).toEqual({
      name: "alloy-gateway",
      port: { number: 4319 },
    });
    expect(ingress?.spec.tls).toEqual([{ hosts: ["otlp-metrics"] }]);

    const application = documents
      .map((document) => ApplicationSchema.safeParse(document))
      .find((result) => result.success);
    if (!application?.success) {
      throw new Error("alloy-gateway Application was not synthesized");
    }
    expect(
      application.data.spec.source.helm.valuesObject.alloy.extraPorts,
    ).toEqual([
      { name: "otlp-http", port: 4318, targetPort: 4318, protocol: "TCP" },
      { name: "otlp-metrics", port: 4319, targetPort: 4319, protocol: "TCP" },
    ]);
  });
});

describe("Alloy gateway stateless Tempo forwarder", () => {
  it("batches every trace unconditionally into Tempo without tail-sampling or retired consumers", () => {
    const gateway = block('otelcol.receiver.otlp "gateway"');
    expect(gateway).toContain("traces = [otelcol.processor.batch.tempo.input]");
    expect(block('otelcol.processor.batch "tempo"')).toContain(
      "traces = [otelcol.exporter.otlphttp.tempo.input]",
    );
    expect(block('otelcol.exporter.otlphttp "tempo"')).toContain(
      'endpoint = "http://tempo.tempo.svc.cluster.local:4318"',
    );
    expect(ALLOY_GATEWAY_CONFIG).not.toContain("tail_sampling");
    expect(ALLOY_GATEWAY_CONFIG.toLowerCase()).not.toContain("phoenix");
    expect(ALLOY_GATEWAY_CONFIG).not.toContain("px_");
    expect(ALLOY_GATEWAY_CONFIG.toLowerCase()).not.toContain("braintrust");
  });

  it("mounts only Prometheus remote-write credentials", () => {
    const documents = synth();
    const secretItems = documents
      .map((document) => OnePasswordItemSchema.safeParse(document))
      .flatMap((result) => (result.success ? [result.data.metadata.name] : []));
    expect(secretItems).toEqual(["alloy-gateway-monitoring-api-auth"]);

    const application = documents
      .map((document) => ApplicationSchema.safeParse(document))
      .find((result) => result.success);
    if (!application?.success) {
      throw new Error("alloy-gateway Application was not synthesized");
    }
    expect(
      application.data.spec.source.helm.valuesObject.alloy.extraEnv.map(
        (entry) => entry.name,
      ),
    ).toEqual(["PROMETHEUS_WRITE_TOKEN"]);
  });

  it("splits grafana/alloy tag and digest for both alloy and alloy-gateway so app.kubernetes.io/version stays a valid label", () => {
    const app = new App();
    const chart = new Chart(app, "test-alloy-images");
    createAlloyApp(chart);
    createAlloyGatewayApp(chart);
    const applications = parseAllDocuments(app.synthYaml())
      .map((document) =>
        AlloyImageApplicationSchema.safeParse(document.toJS() as unknown),
      )
      .flatMap((result) => (result.success ? [result.data] : []));
    expect(applications.map((item) => item.metadata.name).toSorted()).toEqual([
      "alloy",
      "alloy-gateway",
    ]);
    for (const application of applications) {
      const { tag, digest } = application.spec.source.helm.valuesObject.image;
      expect(tag).not.toContain("@");
      expect(tag).not.toContain(":");
      expect(digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    }
  });
});
