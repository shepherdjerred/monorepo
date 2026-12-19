import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  findTemporalResource,
  synthesizeTemporalResources,
} from "@shepherdjerred/homelab/cdk8s/src/temporal-test-resources.ts";

function resources() {
  return synthesizeTemporalResources(".test-synth-temporal-workflow-boundary");
}

describe("central Temporal Workflow boundary", () => {
  test.each(["candidate"] as const)(
    "runs a credentialless %s Workflow-only role",
    (track) => {
      const deployment = findTemporalResource(
        resources(),
        "Deployment",
        `temporal-temporal-workflows-${track}`,
      );
      const pod = z
        .object({
          template: z.object({
            metadata: z.object({ labels: z.record(z.string(), z.string()) }),
            spec: z.object({
              automountServiceAccountToken: z.literal(false),
              containers: z.array(
                z.object({
                  image: z.string(),
                  env: z.array(
                    z.object({
                      name: z.string(),
                      value: z.string().optional(),
                    }),
                  ),
                  volumeMounts: z.array(
                    z.object({ mountPath: z.string(), name: z.string() }),
                  ),
                }),
              ),
              volumes: z.array(
                z.object({
                  emptyDir: z.object({}).loose().optional(),
                  secret: z.unknown().optional(),
                }),
              ),
            }),
          }),
        })
        .parse(deployment.spec).template;
      const container = pod.spec.containers[0];
      if (container === undefined) {
        throw new Error("Temporal Workflow container is missing");
      }

      expect(pod.metadata.labels).toMatchObject({
        app: "temporal-worker",
        component: `central-workflows-${track}`,
        "worker-family": "central-workflows",
      });
      expect(container.env).toContainEqual({
        name: "TEMPORAL_WORKER_ROLE",
        value: "workflows",
      });
      // This role is the only one that actually hosts workflow code, so it
      // must resolve the temporal-call-graph-tracing flag itself (worker.ts
      // main() calls initializeCallGraphTracing() unconditionally). Flags
      // evaluation on port 7361 is credentialless, so these three vars stay
      // credential-free: no secretKeyRef, no token, unlike the application
      // secrets this role is deliberately denied.
      expect(container.env.map((variable) => variable.name).sort()).toEqual([
        "BUGSINK_DSN",
        "ENVIRONMENT",
        "FEATURE_FLAGS_MODE",
        "FLAGS_DEPLOYMENT",
        "FLAGS_TRANSPORT",
        "FLAGS_URL",
        "OTEL_EXPORTER_OTLP_ENDPOINT",
        "OTEL_SERVICE_NAME",
        "OTLP_ENDPOINT",
        "TELEMETRY_ENABLED",
        "TELEMETRY_SERVICE_NAME",
        "TEMPORAL_ADDRESS",
        "TEMPORAL_METRICS_ADDRESS",
        "TEMPORAL_NAMESPACE",
        "TEMPORAL_WORKER_DEPLOYMENT_NAME",
        "TEMPORAL_WORKER_ROLE",
        "TZ",
      ]);
      // Namespace isolation: this role polls the active prod namespace only.
      expect(container.env).toContainEqual({
        name: "TEMPORAL_NAMESPACE",
        value: "prod",
      });
      expect(container.env).toContainEqual({
        name: "TEMPORAL_WORKER_DEPLOYMENT_NAME",
        value: "monorepo-central-workflows",
      });
      expect(container.image).toContain(
        "required `Delivery requires image:temporal-worker`",
      );
      expect(container.volumeMounts).toEqual([
        { mountPath: "/tmp", name: `central-workflows-${track}-tmp` },
      ]);
      expect(pod.spec.volumes).toHaveLength(1);
      expect(pod.spec.volumes[0]?.emptyDir).toBeDefined();
      expect(pod.spec.volumes[0]?.secret).toBeUndefined();
      expect(JSON.stringify(deployment.spec)).not.toContain("secretKeyRef");
    },
  );

  test("allows only metrics ingress and required control-plane egress", () => {
    const policy = findTemporalResource(
      resources(),
      "NetworkPolicy",
      "temporal-central-workflows-netpol",
    );
    const spec = z
      .object({
        podSelector: z.object({
          matchLabels: z.record(z.string(), z.string()),
        }),
        ingress: z.array(z.unknown()),
        egress: z.array(
          z.object({
            to: z
              .array(
                z.object({
                  namespaceSelector: z
                    .object({
                      matchLabels: z.record(z.string(), z.string()).optional(),
                    })
                    .optional(),
                }),
              )
              .optional(),
            ports: z.array(
              z.object({ port: z.number(), protocol: z.string() }),
            ),
          }),
        ),
      })
      .parse(policy.spec);
    const ports = spec.egress
      .flatMap((rule) =>
        rule.ports.map((port) => `${port.protocol}:${String(port.port)}`),
      )
      .sort();

    expect(spec.podSelector.matchLabels).toEqual({
      "worker-family": "central-workflows",
    });
    expect(spec.ingress).toHaveLength(1);
    // TCP:7361 is Flags evaluation (this role's temporal-call-graph-tracing
    // check) and TCP:8080 is Loki's gateway (the image's default OTLP logs
    // endpoint), and TCP:7371 is Errors ingest for retained Delivery workers
    // whose build-suffixed component no shared selector can name — still no
    // general TCP:443 egress.
    expect(ports).toEqual([
      "TCP:4318",
      "TCP:53",
      "TCP:7233",
      "TCP:7361",
      "TCP:7371",
      "TCP:8080",
      "UDP:53",
    ]);
    expect(ports).not.toContain("TCP:443");
    const flagsRule = spec.egress.find((rule) =>
      rule.ports.some((port) => port.port === 7361),
    );
    expect(flagsRule?.to).toEqual([
      {
        namespaceSelector: {
          matchLabels: { "kubernetes.io/metadata.name": "flags" },
        },
      },
    ]);
    const lokiRule = spec.egress.find((rule) =>
      rule.ports.some((port) => port.port === 8080),
    );
    expect(lokiRule?.to).toEqual([
      {
        namespaceSelector: {
          matchLabels: { "kubernetes.io/metadata.name": "loki" },
        },
      },
    ]);
    const otlpRule = spec.egress.find((rule) =>
      rule.ports.some((port) => port.port === 4318),
    );
    expect(otlpRule?.to).toEqual([
      {
        namespaceSelector: {
          matchLabels: { "kubernetes.io/metadata.name": "alloy-gateway" },
        },
      },
    ]);
  });

  test("admits frozen-pool worker recipes through the Temporal server", () => {
    const serverPolicy = findTemporalResource(
      resources(),
      "NetworkPolicy",
      "temporal-server-netpol",
    );
    const serialized = JSON.stringify(serverPolicy.spec);
    expect(serialized).toContain('"worker-family":"central-workflows"');
    expect(serialized).toContain('"port":7233');
  });

  test.each(["candidate"])("scrapes only the %s Workflow track", (track) => {
    const synthesized = resources();
    for (const serviceName of [
      `temporal-temporal-workflows-${track}-metrics-service`,
      `temporal-workflows-${track}-app-metrics`,
    ]) {
      const service = findTemporalResource(synthesized, "Service", serviceName);
      const spec = z
        .object({ selector: z.record(z.string(), z.string()) })
        .parse(service.spec);
      expect(spec.selector).toEqual({
        component: `central-workflows-${track}`,
      });
    }
  });
});

test.each(["candidate"])(
  "attributes the %s SDK metrics to their actual Temporal namespace",
  (track) => {
    const monitor = findTemporalResource(
      resources(),
      "ServiceMonitor",
      `temporal-workflows-${track}-metrics-service-monitor`,
    );
    expect(monitor.spec).toMatchObject({
      endpoints: [
        {
          metricRelabelings: [
            {
              action: "replace",
              sourceLabels: ["exported_namespace"],
              regex: "(.+)",
              targetLabel: "temporal_namespace",
              replacement: "$1",
            },
          ],
        },
      ],
    });
  },
);
