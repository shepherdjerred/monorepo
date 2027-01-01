import type { ResolvedServiceScaffoldSpec } from "@shepherdjerred/ops-model/service-scaffold/schema.ts";

/** Bun hosted runtime templates: config, observability, HTTP server, worker bootstrap, Dockerfile. */

export type BunDockerPins = {
  readonly syntax: string;
  readonly base: string;
};

export function observabilityDependencies({
  flags,
  errors,
  otel,
}: Pick<ResolvedServiceScaffoldSpec, "flags" | "errors" | "otel">): Record<
  string,
  string
> {
  return {
    ...(flags ? { "@shepherdjerred/feature-flags": "workspace:*" } : {}),
    ...(errors
      ? {
          "@sentry/bun": "^11.18.0",
          "@shepherdjerred/errors-config": "workspace:*",
        }
      : {}),
    ...(otel
      ? {
          "@opentelemetry/context-async-hooks": "^3.1.1",
          "@opentelemetry/exporter-trace-otlp-http": "^0.301.2",
          "@opentelemetry/resources": "^3.1.1",
          "@opentelemetry/sdk-node": "^0.301.2",
          "@opentelemetry/sdk-trace": "^3.1.1",
          "@opentelemetry/semantic-conventions": "^1.45.0",
        }
      : {}),
  };
}

export function configSource(options: ResolvedServiceScaffoldSpec): string {
  const { name, port, database, flags, errors, otel } = options;
  const serverPort = port ?? 7400;
  const imports = [
    'import { defineConfig } from "@shepherdjerred/config";',
    ...(flags
      ? [
          'import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";',
        ]
      : []),
    'import { z } from "zod";',
  ];
  const fields: string[] = [
    '  HOST: z.string().min(1).default("0.0.0.0"),',
    `  PORT: z.coerce.number().int().min(0).max(65_535).default(${String(serverPort)}),`,
    '  ENVIRONMENT: z.enum(["production", "beta", "development", "test"]).default("production"),',
  ];
  if (database === "postgres") {
    fields.push(
      "  DATABASE_URL: z.preprocess(emptyStringToUndefined, z.url().optional()),",
    );
  }
  if (flags) {
    fields.push(
      "  FEATURE_FLAGS_MODE: z.preprocess(emptyStringToUndefined, FeatureFlagModeSchema.optional()),",
      `  FLAGS_DEPLOYMENT: z.string().min(1).default("${name}/prod"),`,
    );
  }
  if (errors) {
    fields.push(
      "  ERRORS_DSN: z.preprocess(emptyStringToUndefined, z.url().optional()),",
      "  VERSION: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),",
    );
  }
  if (otel) {
    fields.push(
      "  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(emptyStringToUndefined, z.url().optional()),",
    );
  }
  return `${imports.join("\n")}

function emptyStringToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

export const BootstrapSchema = z.object({
${fields.join("\n")}
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function loadBootstrap(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Bootstrap {
  return BootstrapSchema.parse(env);
}

export function createBehaviorConfig() {
  return defineConfig({ sources: {},
    definition: {
      telemetryEnabled: {
        schema: z.boolean(),
        sources: ["default"],
        default: ${String(otel)},
      },
    },
  });
}
`;
}

export function observabilitySource(
  options: ResolvedServiceScaffoldSpec,
): string {
  const { name, errors, otel } = options;
  const imports: string[] = ['import type { Bootstrap } from "./config.ts";'];
  if (errors) {
    imports.push(
      'import {\n  flushServerErrors,\n  initServerErrorReporting,\n  reportServerError,\n  resolveErrorsDsn,\n} from "@shepherdjerred/errors-config/server";',
    );
  }
  if (otel) {
    imports.push(
      'import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";',
      'import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";',
      'import { resourceFromAttributes } from "@opentelemetry/resources";',
      'import { NodeSDK } from "@opentelemetry/sdk-node";',
      'import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";',
      'import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";',
    );
  }

  const initBody: string[] = [];
  if (errors) {
    initBody.push(`  initServerErrorReporting({
    ERRORS_DSN: resolveErrorsDsn(),
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });`);
  }
  if (otel) {
    initBody.push(`  if (config.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined) {
    sdk = new NodeSDK({
      resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: "${name}" }),
      spanProcessors: [
        new BatchSpanProcessor({
          exporter: new OTLPTraceExporter({
            url: \`\${config.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\\/$/u, "")}/v1/traces\`,
          }),
        }),
      ],
      contextManager: new AsyncLocalStorageContextManager(),
    });
    sdk.start();
  }`);
  }
  if (initBody.length === 0) {
    initBody.push("  void config;");
  }

  const shutdownCalls: string[] = [];
  if (otel) shutdownCalls.push("sdk?.shutdown()");
  if (errors) shutdownCalls.push("flushServerErrors()");

  return `${imports.join("\n")}

${otel ? "let sdk: NodeSDK | undefined;\n" : ""}
export function initializeObservability(config: Bootstrap): void {
${initBody.join("\n")}
}

export function reportError(error: unknown): void {
  ${errors ? "reportServerError(error);" : "console.error(error);"}
}

export async function shutdownObservability(): Promise<void> {
  ${shutdownCalls.length === 0 ? "return;" : `await Promise.all([${shutdownCalls.join(", ")}]);`}
  ${otel ? "sdk = undefined;" : ""}
}
`;
}

export function bunServerSource({
  name,
  errors,
}: ResolvedServiceScaffoldSpec): string {
  const metricPrefix = name.replaceAll("-", "_");
  const dispatch = `const pathname = new URL(request.url).pathname;
    if (pathname === "/healthz") {
      requestsTotal.inc({ path: "/healthz", status: "200" });
      return new Response("ok");
    }
    if (pathname === "/readyz") {
      const ready = isReady();
      requestsTotal.inc({ path: "/readyz", status: ready ? "200" : "503" });
      return new Response(ready ? "ok" : "not ready", { status: ready ? 200 : 503 });
    }
    if (pathname === "/metrics") {
      return new Response(await register.metrics(), {
        headers: { "content-type": register.contentType },
      });
    }
    requestsTotal.inc({ path: "other", status: "404" });
    return new Response("not found", { status: 404 });`;
  const handleBody = errors
    ? `try {\n      ${dispatch}\n    } catch (error) {\n      reportError(error);\n      requestsTotal.inc({ path: "error", status: "500" });\n      return new Response("internal server error", { status: 500 });\n    }`
    : dispatch;
  return `import { Counter, Registry } from "prom-client";
${errors ? 'import { reportError } from "./observability.ts";\n' : ""}
export type ServerHandle = {
  readonly handle: (request: Request) => Promise<Response>;
  readonly register: Registry;
};

/** Answers kubelet liveness/readiness probes, Prometheus scrapes, and smoke runs. */
export function createHandler(
  isReady: () => boolean = () => true,
): ServerHandle {
  const register = new Registry();
  register.setDefaultLabels({ service: "${name}" });
  const requestsTotal = new Counter({
    name: "${metricPrefix}_http_requests_total",
    help: "Total HTTP requests served by ${name}",
    labelNames: ["path", "status"] as const,
    registers: [register],
  });

  const handle = async (request: Request): Promise<Response> => {
    ${handleBody}
  };

  return { handle, register };
}

export function startServer(
  port: number,
  hostname: string,
  isReady?: () => boolean,
) {
  const { handle } = createHandler(isReady);
  const server = Bun.serve({ port, hostname, fetch: handle });
  console.warn(\`${name} listening on :\${String(server.port)}\`);
  return server;
}
`;
}

export function workerBootstrapSource({
  name,
}: ResolvedServiceScaffoldSpec): string {
  return `/** Temporal worker bootstrap placeholder for \`${name}\`. */
export type WorkerRuntime = { readonly taskQueue: string; readonly stop: () => Promise<void> };

export function startWorkerRuntime(taskQueue = "${name}"): WorkerRuntime {
  return { taskQueue, stop: () => Promise.resolve() };
}
`;
}

export function bunEntrypointSource({
  kind,
  errors,
}: ResolvedServiceScaffoldSpec): string {
  const workerImport =
    kind === "worker"
      ? 'import { startWorkerRuntime } from "./worker.ts";\n'
      : "";
  const workerStart =
    kind === "worker"
      ? "\n  const worker = startWorkerRuntime();\n  void worker;"
      : "";
  const startCall =
    kind === "console"
      ? "startServer(config.PORT, config.HOST, shutdownObservability);"
      : "startServer(config.PORT, config.HOST);";
  const body = `  const config = loadBootstrap();\n  initializeObservability(config);\n  ${startCall}${workerStart}`;
  const imports = `import { loadBootstrap } from "./config.ts";
import { initializeObservability, shutdownObservability } from "./observability.ts";
import { startServer } from "./server.ts";
${workerImport}`;
  return errors
    ? `import { runWithServerErrors } from "@shepherdjerred/errors-config/server";\n${imports}\nawait runWithServerErrors(() => {\n${body}\n});\n`
    : `${imports}\n${body}\nvoid shutdownObservability;\n`;
}

export const BUN_SERVER_TEST = `import { expect, test } from "vitest";
import { createHandler } from "./server.ts";

test("reports liveness, readiness, and Prometheus metrics", async () => {
  const { handle } = createHandler();
  const health = await handle(new Request("http://localhost/healthz"));
  expect(health.status).toBe(200);
  expect(await health.text()).toBe("ok");

  const ready = await handle(new Request("http://localhost/readyz"));
  expect(ready.status).toBe(200);

  const metrics = await handle(new Request("http://localhost/metrics"));
  expect(metrics.status).toBe(200);
  expect(await metrics.text()).toContain("http_requests_total");
});

test("answers 404 elsewhere", async () => {
  const { handle } = createHandler();
  expect((await handle(new Request("http://localhost/"))).status).toBe(404);
});
`;

function bunWorkspaceCopyDirs(options: ResolvedServiceScaffoldSpec): {
  buildDirs: string[];
  runtimeDirs: string[];
} {
  const shared = [
    "packages/config",
    ...(options.flags ? ["packages/feature-flags"] : []),
    ...(options.errors ? ["packages/errors-config"] : []),
  ];
  const consoleBuild =
    options.kind === "console"
      ? [
          "packages/console-ui",
          "packages/console-client",
          "packages/console-server",
          "packages/ops-model",
        ]
      : [];
  return {
    buildDirs: [
      `packages/${options.name}`,
      "packages/oxlint-config",
      ...shared,
      ...consoleBuild,
    ],
    runtimeDirs: [
      ...shared,
      ...(options.kind === "console" ? ["packages/console-server"] : []),
    ],
  };
}

export function bunDockerfile(
  options: ResolvedServiceScaffoldSpec,
  pins: BunDockerPins,
): string {
  const { name, port, kind, database } = options;
  const serverPort = port ?? 7400;
  const workspace = `@shepherdjerred/${name}`;
  const { buildDirs, runtimeDirs } = bunWorkspaceCopyDirs(options);
  const hasPrisma = database === "postgres";
  const buildReleaseEnv =
    kind === "console" ? "ARG VERSION=dev\nENV VITE_RELEASE=${VERSION}\n" : "";
  const generate = hasPrisma
    ? `RUN cd packages/${name} && bun run generate\n`
    : "";
  const runtimePrisma = hasPrisma
    ? `# Prisma's CLI records per-run state under $HOME; keep it out of the layer.
RUN cd packages/${name} && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \\
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
`
    : "";
  const checkpointEnv = hasPrisma ? "ENV CHECKPOINT_DISABLE=1\n" : "";
  const smokeCmd = hasPrisma
    ? `RUN bunx --no-install prisma --version && \\
    bun /app/ci/scripts/images/smoke-app-in-image.ts`
    : "RUN bun /app/ci/scripts/images/smoke-app-in-image.ts";

  return `${pins.syntax}
${pins.base}
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
FROM base AS manifests
COPY --parents \\
  package.json bun.lock patches/ scripts/package.json \\
  packages/*/package.json packages/*/packages/*/package.json packages/docs/wiki/package.json \\
  packages/homelab/images/caddy-s3proxy/plugin/package.json packages/homelab/src/cdk8s/package.json \\
  packages/homelab/src/helm-types/package.json packages/homelab/src/talos/seccomp/package.json \\
  /workspace/
COPY --parents \\
  ci/scripts/images/workspace-manifests.ts \\
  ci/scripts/images/install-projection/install-projection.ts \\
  ci/scripts/selectors/select-image-targets-workspaces.ts \\
  packages/ops-model/src/images/image-selection-lockfile.ts \\
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure '${workspace}'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '${workspace}'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS build
COPY --parents tsconfig.base.json ${buildDirs.join(" ")} ./
${generate}${buildReleaseEnv}RUN cd packages/${name} && bun run build

FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --production --filter '${workspace}'
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY --from=manifests /closure/workspaces/ ./

FROM base AS runtime
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
COPY --from=build --exclude=node_modules /app/packages/${name} /app/packages/${name}
COPY --parents ${hasPrisma ? "tsconfig.base.json " : ""}${runtimeDirs.join(" ")} ./
${runtimePrisma}WORKDIR /app/packages/${name}
# The Errors release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=\${VERSION}
ENV NODE_ENV=production HOME=/tmp
${checkpointEnv}LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE ${String(serverPort)}
USER 1000:1000
CMD ["bun", "src/index.ts"]

FROM runtime AS smoke
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=${name}
ENV CI_IMAGE_SMOKE_TARGET=\${SMOKE_TARGET}
${smokeCmd}

FROM runtime AS image
`;
}
