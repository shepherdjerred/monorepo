import { Testing } from "cdk8s";
import { Deployment, Secret, type EnvValue } from "cdk8s-plus-31";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  bugsinkEnv,
  bunServerEnv,
  errorsEnv,
  flagsEnv,
  flagsEnvVars,
  FLAGS_EVALUATION_URL,
  FLAGS_MANAGEMENT_URL,
  inClusterErrorsDsn,
  otelEnv,
  seaweedfsS3,
  telemetryEnv,
} from "./runtime-env.ts";

const EnvEntry = z.object({
  name: z.string(),
  value: z.string().optional(),
  valueFrom: z
    .object({
      secretKeyRef: z.object({ name: z.string(), key: z.string() }),
    })
    .optional(),
});
const Workload = z.object({
  kind: z.literal("Deployment"),
  spec: z.object({
    template: z.object({
      spec: z.object({
        containers: z.array(z.object({ env: z.array(EnvEntry) })),
      }),
    }),
  }),
});

/**
 * The container's environment as it renders: a list, in declaration order.
 * Asserting on the rendered list rather than the returned object is the point,
 * because the order is what an adopting workload must not change.
 */
function render(
  build: (chart: ReturnType<typeof Testing.chart>) => Record<string, EnvValue>,
) {
  const chart = Testing.chart();
  const envVariables = build(chart);
  new Deployment(chart, "workload", {
    containers: [{ image: "example", envVariables }],
  });
  const workloads = Testing.synth(chart).flatMap((document) => {
    const parsed = Workload.safeParse(document);
    return parsed.success ? [parsed.data] : [];
  });
  return workloads.flatMap((workload) =>
    workload.spec.template.spec.containers.flatMap((container) =>
      container.env.map((entry) =>
        entry.valueFrom === undefined
          ? `${entry.name}=${entry.value ?? ""}`
          : `${entry.name}<-${entry.valueFrom.secretKeyRef.name}/${entry.valueFrom.secretKeyRef.key}`,
      ),
    ),
  );
}

describe("bunServerEnv", () => {
  test("declares HOME, HOST and the port, in that order", () => {
    expect(render(() => bunServerEnv(7440))).toEqual([
      "HOME=/tmp",
      "HOST=0.0.0.0",
      "PORT=7440",
    ]);
  });
});

describe("flagsEnv", () => {
  test("declares the mode first, then deployment, credentialless evaluation URL and the tRPC transport", () => {
    expect(render(() => flagsEnv({ deployment: "tracker/prod" }))).toEqual([
      "FEATURE_FLAGS_MODE=flags",
      "FLAGS_DEPLOYMENT=tracker/prod",
      `FLAGS_URL=${FLAGS_EVALUATION_URL}`,
      "FLAGS_TRANSPORT=trpc",
    ]);
    expect(FLAGS_EVALUATION_URL).toBe(
      "http://flags.flags.svc.cluster.local:7361",
    );
    expect(FLAGS_MANAGEMENT_URL).toBe(
      "http://flags.flags.svc.cluster.local:7360",
    );
  });
});

describe("flagsEnvVars", () => {
  test("is flagsEnv as raw container env entries, in the same order", () => {
    expect(flagsEnvVars({ deployment: "storm/prod" })).toEqual([
      { name: "FEATURE_FLAGS_MODE", value: "flags" },
      { name: "FLAGS_DEPLOYMENT", value: "storm/prod" },
      { name: "FLAGS_URL", value: FLAGS_EVALUATION_URL },
      { name: "FLAGS_TRANSPORT", value: "trpc" },
    ]);
  });
});

describe("otelEnv", () => {
  test("declares canonical OTLP endpoint and service name", () => {
    expect(render(() => otelEnv("storm-account"))).toEqual([
      "OTEL_EXPORTER_OTLP_ENDPOINT=http://alloy-gateway.alloy-gateway.svc.cluster.local:4318",
      "OTEL_SERVICE_NAME=storm-account",
    ]);
  });
});

describe("telemetryEnv", () => {
  const endpoint =
    "OTLP_ENDPOINT=http://alloy-gateway.alloy-gateway.svc.cluster.local:4318";
  const otelEndpoint =
    "OTEL_EXPORTER_OTLP_ENDPOINT=http://alloy-gateway.alloy-gateway.svc.cluster.local:4318";

  test("without a service name it emits the switch plus legacy and canonical endpoints", () => {
    expect(render(() => telemetryEnv())).toEqual([
      "TELEMETRY_ENABLED=true",
      endpoint,
      otelEndpoint,
    ]);
  });

  test("the service name follows the endpoint by default", () => {
    expect(render(() => telemetryEnv({ serviceName: "worker" }))).toEqual([
      "TELEMETRY_ENABLED=true",
      endpoint,
      otelEndpoint,
      "TELEMETRY_SERVICE_NAME=worker",
      "OTEL_SERVICE_NAME=worker",
    ]);
  });

  test("serviceNameFirst declares the service name before the endpoint", () => {
    expect(
      render(() =>
        telemetryEnv({ serviceName: "tracker", serviceNameFirst: true }),
      ),
    ).toEqual([
      "TELEMETRY_ENABLED=true",
      "TELEMETRY_SERVICE_NAME=tracker",
      "OTEL_SERVICE_NAME=tracker",
      endpoint,
      otelEndpoint,
    ]);
  });
});

describe("errorsEnv", () => {
  test("emits canonical ERRORS_DSN and backward-compatible BUGSINK_DSN for inline project config", () => {
    const dsn = inClusterErrorsDsn(47, "a7f3c1e8b4d249068e5a2f9c71b40d63");
    expect(dsn).toBe(
      "http://a7f3c1e8b4d249068e5a2f9c71b40d63@errors-ingest.errors.svc.cluster.local:7371/47",
    );
    expect(
      render(() =>
        errorsEnv({
          projectId: 47,
          publicKey: "a7f3c1e8b4d249068e5a2f9c71b40d63",
        }),
      ),
    ).toEqual([`ERRORS_DSN=${dsn}`, `BUGSINK_DSN=${dsn}`]);
  });

  test("emits canonical ERRORS_DSN and BUGSINK_DSN from secret", () => {
    expect(
      render((chart) =>
        errorsEnv(Secret.fromSecretName(chart, "secret", "app-secrets")),
      ),
    ).toEqual([
      "ERRORS_DSN<-app-secrets/BUGSINK_DSN",
      "BUGSINK_DSN<-app-secrets/BUGSINK_DSN",
    ]);
  });
});

describe("bugsinkEnv", () => {
  test("by default it is the DSN from the workload's secret", () => {
    expect(
      render((chart) =>
        bugsinkEnv(Secret.fromSecretName(chart, "secret", "app-secrets")),
      ),
    ).toEqual(["BUGSINK_DSN<-app-secrets/BUGSINK_DSN"]);
  });

  test("a report adds the switch, environment and release around the DSN", () => {
    expect(
      render((chart) =>
        bugsinkEnv(Secret.fromSecretName(chart, "secret", "app-secrets"), {
          environment: "production",
          release: "1.2.3",
        }),
      ),
    ).toEqual([
      "BUGSINK_ENABLED=true",
      "BUGSINK_DSN<-app-secrets/BUGSINK_DSN",
      "BUGSINK_ENVIRONMENT=production",
      "BUGSINK_RELEASE=1.2.3",
    ]);
  });
});

describe("seaweedfsS3", () => {
  const Item = z.object({
    kind: z.literal("OnePasswordItem"),
    metadata: z.object({
      name: z.string(),
      namespace: z.string().optional(),
    }),
    spec: z.object({ itemPath: z.string() }),
  });

  function items(name?: string, namespace?: string) {
    const chart = Testing.chart();
    seaweedfsS3.item(chart, "s3-credentials", name, namespace);
    return Testing.synth(chart).map((document) => Item.parse(document));
  }

  test("the mirrored item points at the shared credentials in the homelab vault", () => {
    const [item] = items("relay-seaweedfs-s3-credentials");
    expect(item?.metadata.name).toBe("relay-seaweedfs-s3-credentials");
    expect(item?.metadata.namespace).toBeUndefined();
    expect(item?.spec.itemPath).toMatch(
      /^vaults\/[a-z0-9]+\/items\/vet52jaeh75chsalu6lulugium$/u,
    );
  });

  test("an explicit namespace is stamped on the mirrored item metadata", () => {
    const [item] = items("tempo-seaweedfs-s3", "tempo");
    expect(item?.metadata).toEqual({
      name: "tempo-seaweedfs-s3",
      namespace: "tempo",
    });
  });

  test("without a name the item keeps the name cdk8s derives from its id", () => {
    const [item] = items();
    expect(item?.metadata.name).toContain("s3-credentials");
  });

  test("credentials map the item's SEAWEEDFS fields onto the AWS variable names", () => {
    expect(
      render((chart) =>
        seaweedfsS3.credentialsEnv(
          Secret.fromSecretName(chart, "secret", "s3-credentials"),
        ),
      ),
    ).toEqual([
      "AWS_ACCESS_KEY_ID<-s3-credentials/SEAWEEDFS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY<-s3-credentials/SEAWEEDFS_SECRET_ACCESS_KEY",
    ]);
  });
});
