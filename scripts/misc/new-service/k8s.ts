import {
  serviceActivationConstant,
  serviceEndpointConstant,
  servicePascalCase,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";

/** CDK8s resources, chart, chart test, Argo Application, and Helm Chart.yaml templates. */

const HOMELAB = "@shepherdjerred/homelab/cdk8s/src";

export type ErrorsProjectSeedInfo = {
  readonly id: number;
  readonly publicKey: string;
};

const RESOURCES = `{
          cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
          memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
        }`;

function activationGate(name: string): string {
  return `/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run \`toolkit service activate ${name}\`.
 */
export const ${serviceActivationConstant(name)} = false;`;
}

function buildContainerEnvLines(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): string[] {
  const { name, port, database, flags, errors, otel } = options;
  const serverPort = port ?? 7400;
  const lines: string[] = [];
  if (database === "postgres") {
    lines.push("          ...database.env,");
  }
  lines.push(
    `          ...bunServerEnv(${String(serverPort)}),`,
    '          ENVIRONMENT: EnvValue.fromValue("production"),',
  );
  if (flags) {
    lines.push(`          ...flagsEnv({ deployment: "${name}/prod" }),`);
  }
  if (otel) {
    lines.push(`          ...telemetryEnv({ serviceName: "${name}" }),`);
  }
  if (errors && errorsProject !== undefined) {
    lines.push(
      `          BUGSINK_DSN: EnvValue.fromValue(\`http://${errorsProject.publicKey}@\${ERRORS_INGEST_ENDPOINT.host}:\${String(ERRORS_INGEST_ENDPOINT.port)}/${String(errorsProject.id)}\`),`,
    );
  }
  return lines;
}

function buildEgressLines(options: ResolvedServiceScaffoldSpec): string[] {
  const lines = ["          dnsEgressRule(),"];
  if (options.database === "postgres") {
    lines.push("          database.egress,");
  }
  if (options.flags) {
    lines.push("          flagsEgress(),");
  }
  if (options.otel) {
    lines.push("          otlpEgress(),");
  }
  if (options.errors) {
    lines.push(`          {
            to: [ERRORS_INGEST_ENDPOINT.peer()],
            ports: [ERRORS_INGEST_ENDPOINT.tcp()],
          },`);
  }
  return lines;
}

function databaseSnippets(name: string, database: "postgres" | "none") {
  if (database !== "postgres") {
    return { imports: "", setup: "", init: "", ingressPolicy: "" };
  }
  return {
    imports: `import {
  prismaMigrateInitContainer,
  singleAppDatabase,
} from "${HOMELAB}/misc/first-party/postgres-database.ts";\n`,
    setup: `  const database = singleAppDatabase(chart, {
    app: "${name}",
    provision: true,
    userFlags: [],
  });
`,
    init: `      init: [
        prismaMigrateInitContainer({
          image: firstPartyImageRecipe("${name}"),
          securityContext: restrictedContainer(1000),
          dbEnv: database.env,
        }),
      ],
`,
    ingressPolicy: `\n  database.createClusterIngressPolicy(
    "${name}-postgresql-netpol",
    { app: "${name}" },
    { name: "${name}-postgresql-netpol" },
  );`,
  };
}

function webResourceSource(
  options: ResolvedServiceScaffoldSpec & { host: string },
  errorsProject?: ErrorsProjectSeedInfo,
): string {
  const { name, port, host, database, flags, errors, otel } = options;
  const serverPort = port ?? 7400;
  const endpointName = serviceEndpointConstant(name);
  const envImports = [
    "bunServerEnv",
    ...(flags ? ["flagsEnv"] : []),
    ...(otel ? ["telemetryEnv"] : []),
  ];
  const endpointImports = [
    "defineEndpoint",
    ...(errors ? ["ERRORS_INGEST_ENDPOINT"] : []),
  ];
  const netpolImports = [
    "dnsEgressRule",
    ...(flags ? ["flagsEgress"] : []),
    "nsPeer",
    ...(otel ? ["otlpEgress"] : []),
    "tcp",
  ];
  const db = databaseSnippets(name, database);

  return `import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue } from "cdk8s-plus-31";
import { restrictedContainer } from "${HOMELAB}/misc/common.ts";
import {
  ${endpointImports.join(",\n  ")},
} from "${HOMELAB}/misc/first-party/endpoint.ts";
${db.imports}import {
  ${envImports.join(",\n  ")},
} from "${HOMELAB}/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "${HOMELAB}/misc/first-party/web-service.ts";
import {
  ${netpolImports.join(",\n  ")},
} from "${HOMELAB}/misc/network-policies.ts";
import { firstPartyImageRecipe } from "${HOMELAB}/versions.ts";

${activationGate(name)}

export const ${endpointName} = defineEndpoint({
  namespace: "${name}",
  app: "${name}",
  port: ${String(serverPort)},
  portName: "http",
});

export function create${servicePascalCase(name)}Deployment(chart: Chart) {
${db.setup}  const service = new FirstPartyWebService(chart, "${name}-web-service", {
    name: "${name}",
    port: ${endpointName}.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      automountServiceAccountToken: false,
      dns: { options: [{ name: "ndots", value: "2" }] },
    },
    containers: () => ({
${db.init}      server: {
        image: firstPartyImageRecipe("${name}"),
        securityContext: restrictedContainer(1000),
        resources: ${RESOURCES},
        envVariables: {
${buildContainerEnvLines(options, errorsProject).join("\n")}
        },
      },
    }),
    serviceName: "${name}",
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: "${name}-ingress",
          // Prepared service: activation declares "${host}" in
          // platform-model.json and replaces this with tailnetService("${host}").
          host: {
            host: "${host}",
            namespace: "${name}",
            exposure: "ingress",
          },
        },
      ],
    },
    policies: [
      {
        name: "${name}-app-netpol",
        selects: "app",
        ingress: [
          {
            from: [nsPeer("tailscale"), nsPeer("prometheus")],
            ports: [tcp(${endpointName}.port)],
          },
        ],
        egress: [
${buildEgressLines(options).join("\n")}
        ],
      },
    ],
  });${db.ingressPolicy}
  return service;
}
`;
}

function workerResourceSource(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): string {
  const { name, port, database, flags, errors, otel } = options;
  const serverPort = port ?? 7400;
  const envImports = [
    "bunServerEnv",
    ...(flags ? ["flagsEnv"] : []),
    ...(otel ? ["telemetryEnv"] : []),
  ];
  const netpolImports = [
    "dnsEgressRule",
    ...(flags ? ["flagsEgress"] : []),
    ...(otel ? ["otlpEgress"] : []),
    "prometheusIngressRule",
  ];
  const errorsImport = errors
    ? `import { ERRORS_INGEST_ENDPOINT } from "${HOMELAB}/misc/first-party/endpoint.ts";\n`
    : "";
  const db = databaseSnippets(name, database);

  return `import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Volume } from "cdk8s-plus-31";
import { restrictedContainer } from "${HOMELAB}/misc/common.ts";
${errorsImport}import { httpProbes } from "${HOMELAB}/misc/first-party/kubelet-probes.ts";
${db.imports}import {
  ${envImports.join(",\n  ")},
} from "${HOMELAB}/misc/first-party/runtime-env.ts";
import { FirstPartyWorker } from "${HOMELAB}/misc/first-party/worker.ts";
import {
  ${netpolImports.join(",\n  ")},
} from "${HOMELAB}/misc/network-policies.ts";
import { firstPartyImageRecipe } from "${HOMELAB}/versions.ts";

${activationGate(name)}

export function create${servicePascalCase(name)}Deployment(chart: Chart) {
${db.setup}  const worker = new FirstPartyWorker(chart, "${name}-worker", {
    name: "${name}",
    deployment: {
      podMetadata: { labels: { app: "${name}" } },
      automountServiceAccountToken: false,
      dns: { options: [{ name: "ndots", value: "2" }] },
    },
    containers: () => ({
${db.init}      main: {
        name: "${name}",
        image: firstPartyImageRecipe("${name}"),
        securityContext: restrictedContainer(1000),
        resources: ${RESOURCES},
        ports: [{ number: ${String(serverPort)}, name: "metrics" }],
        ...httpProbes(${String(serverPort)}, {
          live: "/healthz",
          ready: "/readyz",
          startup: { failureThreshold: 18 },
        }),
        envVariables: {
${buildContainerEnvLines(options, errorsProject).join("\n")}
        },
        volumeMounts: [
          {
            path: "/tmp",
            volume: Volume.fromEmptyDir(chart, "${name}-tmp", "tmp"),
          },
        ],
      },
    }),
    metrics: {
      serviceId: "${name}-metrics",
      app: "${name}",
      port: ${String(serverPort)},
      monitorName: "${name}",
    },
    policies: [
      {
        name: "${name}-app-netpol",
        selects: "app",
        ingress: [prometheusIngressRule([${String(serverPort)}])],
        egress: [
${buildEgressLines(options).join("\n")}
        ],
      },
    ],
  });${db.ingressPolicy}
  return worker;
}
`;
}

export function resourceSource(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): string {
  if (options.kind === "worker") {
    return workerResourceSource(options, errorsProject);
  }
  if (options.host === undefined) {
    throw new Error(
      "A web or console service needs --host, its tailnet hostname",
    );
  }
  return webResourceSource({ ...options, host: options.host }, errorsProject);
}

export function chartSource({ name }: ResolvedServiceScaffoldSpec): string {
  const pascal = servicePascalCase(name);
  const gate = serviceActivationConstant(name);
  return `import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import { closeActivationGate } from "${HOMELAB}/misc/first-party/activation.ts";
import {
  ${gate},
  create${pascal}Deployment,
} from "${HOMELAB}/resources/${name}/index.ts";

/** Prepared service: the chart is published inactive until its gate opens. */
export function create${pascal}Chart(app: App, active = ${gate}) {
  const chart = new Chart(app, "${name}", {
    namespace: "${name}",
    disableResourceNameHashes: true,
  });
  if (!active) return closeActivationGate(chart);
  new Namespace(chart, "${name}-namespace", { metadata: { name: "${name}" } });
  create${pascal}Deployment(chart);
  return chart;
}
`;
}

export function chartTestSource({
  name,
  kind,
}: ResolvedServiceScaffoldSpec): string {
  const pascal = servicePascalCase(name);
  const hasIngress = kind === "web" || kind === "console";
  return `import { beforeEach, expect, test } from "vitest";
import { App } from "cdk8s";
import { z } from "zod";
import { create${pascal}Chart } from "${HOMELAB}/cdk8s-charts/${name}.ts";
import { resetProbeRegistry } from "${HOMELAB}/misc/probes/probe-registry.ts";

const Manifest = z.looseObject({ kind: z.string() });

beforeEach(resetProbeRegistry);

test("a prepared service renders only its activation marker", () => {
  const resources = create${pascal}Chart(new App(), false).toJson();
  expect(resources).toHaveLength(1);
  expect(resources[0]).toMatchObject({
    kind: "ConfigMap",
    data: { active: "false" },
  });
});

test("an activated service renders its workload", () => {
  const kinds = z
    .array(Manifest)
    .parse(create${pascal}Chart(new App(), true).toJson())
    .map((manifest) => manifest.kind);
  expect(kinds).toEqual(
    expect.arrayContaining([
      "Namespace",
      "Deployment",
      "NetworkPolicy",
      "Service",${hasIngress ? '\n      "Ingress",' : ""}
    ]),
  );
});
`;
}

export function applicationSource({
  name,
}: ResolvedServiceScaffoldSpec): string {
  const gate = serviceActivationConstant(name);
  return `import type { Chart } from "cdk8s";
import { createFirstPartyApplication } from "${HOMELAB}/misc/argo/application.ts";
import { ${gate} } from "${HOMELAB}/resources/${name}/index.ts";

export function create${servicePascalCase(name)}App(chart: Chart, active = ${gate}) {
  if (!active) return;
  return createFirstPartyApplication(chart, {
    name: "${name}",
    namespace: "${name}",
    syncPolicy: {
      automated: { enabled: true },
      syncOptions: ["CreateNamespace=true"],
    },
  });
}
`;
}

export function helmChart({
  name,
  title,
}: ResolvedServiceScaffoldSpec): string {
  return `apiVersion: v2
name: ${name}
description: ${JSON.stringify(title)}
type: application
version: "$version"
appVersion: "$appVersion"
`;
}
