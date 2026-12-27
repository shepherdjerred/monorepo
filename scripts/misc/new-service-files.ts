import {
  serviceActivationConstant,
  servicePascalCase,
  serviceSmokePort,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import {
  consoleFiles,
  DB_SOURCE,
  DB_TEST,
  initialMigrationSql,
  prismaConfigSource,
  prismaSchemaSource,
} from "./new-service-console.ts";
import { rustServiceFiles, type RustDockerPins } from "./new-service-rust.ts";
import {
  BUN_SERVER_TEST,
  bunDockerfile,
  bunEntrypointSource,
  bunServerSource,
  configSource,
  observabilityDependencies,
  observabilitySource,
  workerBootstrapSource,
} from "./new-service/bun-runtime.ts";
import {
  applicationSource,
  chartSource,
  chartTestSource,
  helmChart,
  resourceSource,
  type ErrorsProjectSeedInfo,
} from "./new-service/k8s.ts";

/**
 * Composes every file `new-service.ts` creates for a hosted service:
 * package sources, README, Dockerfile, CDK8s resource & chart, Argo Application,
 * and Helm Chart.yaml.
 */

const CDK8S_ROOT = "packages/homelab/src/cdk8s";
const CATALOG = "catalog:";

export type DockerPins = {
  readonly syntax: string;
  readonly base: string;
  readonly rust: RustDockerPins;
};

/** `storm-brain` as `StormBrain`. */
export function pascalCase(name: string): string {
  return servicePascalCase(name);
}

/** The activation gate's constant: `storm-brain` as `STORM_BRAIN_ACTIVE`. */
export function activationConstant(name: string): string {
  return serviceActivationConstant(name);
}

/** The port the in-image smoke run binds (`port + 10_000`). */
export function smokePort(port: number): number {
  return serviceSmokePort(port);
}

function sorted(
  entries: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(entries).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );
}

function readmeSource(options: ResolvedServiceScaffoldSpec): string {
  const { name, title, kind, runtime, port, host, database } = options;
  const hostLine =
    host === undefined
      ? ""
      : `\n- **Tailnet host:** \`${host}.tailnet-1a49.ts.net\``;
  const portLine =
    port === undefined
      ? ""
      : `\n- **Port:** \`${String(port)}\` (smoke: \`${String(smokePort(port))}\`)`;
  return `# ${title} (\`@shepherdjerred/${name}\`)

First-party ${kind} service (${runtime} runtime).${hostLine}${portLine}
- **Database:** ${database}

## Verification

\`\`\`bash
bunx turbo run build typecheck test lint --filter=@shepherdjerred/${name}
\`\`\`

## Endpoints

- \`GET /healthz\` — liveness probe
- \`GET /readyz\` — readiness probe
- \`GET /metrics\` — Prometheus metrics
`;
}

function bunServicePackageJson(options: ResolvedServiceScaffoldSpec): string {
  const { name, database } = options;
  const dependencies: Record<string, string> = {
    "@shepherdjerred/config": "workspace:*",
    "prom-client": "^15.1.3",
    zod: CATALOG,
    ...observabilityDependencies(options),
  };
  if (database === "postgres") {
    dependencies["@prisma/adapter-pg"] = CATALOG;
    dependencies["@prisma/client"] = CATALOG;
    dependencies["prisma"] = CATALOG;
  }
  const scripts: Record<string, string> = {
    ...(database === "postgres"
      ? {
          generate: "prisma generate",
          "migrate:deploy": "prisma migrate deploy",
        }
      : {}),
    build: "bun build ./src/index.ts --target bun --outdir dist",
    dev: "bun --watch src/index.ts",
    start: "bun src/index.ts",
    test: "bun --no-install --bun vitest --config ../../vitest.config.ts run src",
    "test:ci": "bun ../../scripts/ci/run-ci-test.ts",
    typecheck: "bun --no-install run tsrs --noEmit",
    lint: "oxlint-run . --max-warnings=0",
  };
  return `${JSON.stringify(
    {
      name: `@shepherdjerred/${name}`,
      version: "0.1.0",
      type: "module",
      private: true,
      exports: { "./*": "./src/*" },
      scripts,
      dependencies: sorted(dependencies),
      devDependencies: sorted({
        "@shepherdjerred/oxlint-config": "workspace:*",
        ...(database === "postgres"
          ? { "@shepherdjerred/test-postgres": "workspace:*" }
          : {}),
        "@types/bun": "1.4.5",
        "@vitest/coverage-istanbul": CATALOG,
        tsrs: CATALOG,
        typescript: CATALOG,
        vitest: CATALOG,
      }),
    },
    undefined,
    2,
  )}\n`;
}

function bunOxlintConfig(hasPrisma: boolean): string {
  if (!hasPrisma) {
    return `import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["dist/**"],
});
`;
  }
  return `import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  extraIgnores: ["generated/**", "dist/**"],
  overrides: [
    {
      // Prisma loads its config under Node, where \`Bun\` does not exist.
      files: ["prisma.config.ts"],
      rules: { "custom-rules/prefer-bun-apis": "off" },
    },
  ],
});
`;
}

function bunTsconfig(hasPrisma: boolean): string {
  return `${JSON.stringify(
    {
      extends: "../../tsconfig.base.json",
      compilerOptions: {
        lib: ["ESNext"],
        types: ["bun"],
        noEmit: true,
      },
      include: hasPrisma
        ? ["src", "oxlint.config.ts", "prisma.config.ts"]
        : ["src", "oxlint.config.ts"],
    },
    undefined,
    2,
  )}\n`;
}

function bunHostedPackageFiles(
  options: ResolvedServiceScaffoldSpec,
  pins: DockerPins,
  errorsProject?: ErrorsProjectSeedInfo,
): Readonly<Record<string, string>> {
  const { name, kind, database } = options;
  const base = `packages/${name}`;
  const common: Record<string, string> = {
    [`${base}/Dockerfile`]: bunDockerfile(options, pins),
    [`${base}/src/config.ts`]: configSource(options),
    [`${base}/src/observability.ts`]: observabilitySource(options),
    [`${base}/src/index.ts`]: bunEntrypointSource(options),
  };

  if (kind === "console") {
    return {
      ...common,
      ...consoleFiles(options, errorsProject),
    };
  }

  return {
    ...common,
    [`${base}/package.json`]: bunServicePackageJson(options),
    [`${base}/oxlint.config.ts`]: bunOxlintConfig(database === "postgres"),
    [`${base}/tsconfig.json`]: bunTsconfig(database === "postgres"),
    [`${base}/src/server.ts`]: bunServerSource(options),
    [`${base}/src/server.test.ts`]: BUN_SERVER_TEST,
    ...(kind === "worker"
      ? { [`${base}/src/worker.ts`]: workerBootstrapSource(options) }
      : {}),
    ...(database === "postgres"
      ? {
          [`${base}/prisma.config.ts`]: prismaConfigSource(options),
          [`${base}/prisma/schema.prisma`]: prismaSchemaSource(name),
          [`${base}/prisma/migrations/0001_init/migration.sql`]:
            initialMigrationSql(name),
          [`${base}/src/db.ts`]: DB_SOURCE,
          [`${base}/src/db.test.ts`]: DB_TEST,
        }
      : {}),
  };
}

/** Every file the scaffolder creates for a hosted service. */
export function serviceFiles(
  options: ResolvedServiceScaffoldSpec,
  pins: DockerPins,
  errorsProject?: ErrorsProjectSeedInfo,
): Readonly<Record<string, string>> {
  const { name, runtime } = options;
  const source = `${CDK8S_ROOT}/src`;
  const packageSpecific =
    runtime === "rust"
      ? rustServiceFiles(options, pins.rust, errorsProject)
      : bunHostedPackageFiles(options, pins, errorsProject);

  return {
    [`packages/${name}/README.md`]: readmeSource(options),
    [`${source}/resources/${name}/index.ts`]: resourceSource(
      options,
      errorsProject,
    ),
    [`${source}/cdk8s-charts/${name}.ts`]: chartSource(options),
    [`${source}/cdk8s-charts/${name}.test.ts`]: chartTestSource(options),
    [`${source}/resources/argo-applications/apps/${name}.ts`]:
      applicationSource(options),
    [`${CDK8S_ROOT}/helm/${name}/Chart.yaml`]: helmChart(options),
    ...packageSpecific,
  };
}
