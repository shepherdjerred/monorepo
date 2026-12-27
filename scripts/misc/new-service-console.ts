import {
  servicePascalCase,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { observabilityDependencies } from "./new-service/bun-runtime.ts";
import type { ErrorsProjectSeedInfo } from "./new-service/k8s.ts";
import { escapeHtmlText } from "./new-service/registration-helpers.ts";
import {
  CONFORMANCE_TEST,
  EMPTY_CONFORMANCE_ALLOWLIST,
  consoleBrowserTest,
  consoleMainSource,
  consoleRoutesSource,
  consoleRoutesTest,
  consoleTrpcSource,
} from "./new-service/console-client.ts";

/**
 * First-party Bun console stack template (`--kind console --runtime bun`):
 * - `@shepherdjerred/console-server` + `@shepherdjerred/console-client`
 * - `ConsoleShell` + `CommandPalette` + `ops-theme` cookie bootstrap
 * - `@shepherdjerred/config` + `@shepherdjerred/feature-flags` + `@shepherdjerred/bugsink-config` + OTel
 * - Clean PostgreSQL Prisma schema + initial migration + `migrate:deploy` + `@shepherdjerred/test-postgres`
 * - `vitest.browser.config.ts` + axe browser test + `conformance.test.ts` + empty allowlist.
 */

const CATALOG = "catalog:";

function sorted(
  entries: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(entries).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** Shared anti-FOUC inline theme bootstrap reading `ops-theme` cookie then `localStorage`. */
export const OPS_THEME_BOOTSTRAP_SCRIPT = `<script>(function(){try{var m=document.cookie.match(/(?:^|;\\s*)ops-theme=(light|dark)(?:;|$)/);var p=(m&&m[1])||localStorage.getItem("ops-theme");var t=p==="light"||p==="dark"?p:(matchMedia("(prefers-color-scheme:dark)").matches?"dark":"light");document.documentElement.dataset.theme=t;}catch{}})();</script>`;

function consolePackageJson(options: ResolvedServiceScaffoldSpec): string {
  const { name } = options;
  const dependencies: Record<string, string> = {
    "@hono/bun": CATALOG,
    "@prisma/adapter-pg": CATALOG,
    "@prisma/client": CATALOG,
    "@shepherdjerred/config": "workspace:*",
    "@shepherdjerred/console-server": "workspace:*",
    "@trpc/server": CATALOG,
    hono: CATALOG,
    prisma: CATALOG,
    "prom-client": "^15.1.3",
    react: CATALOG,
    "react-dom": CATALOG,
    zod: CATALOG,
    ...observabilityDependencies(options),
  };
  return `${JSON.stringify(
    {
      name: `@shepherdjerred/${name}`,
      version: "0.1.0",
      type: "module",
      private: true,
      exports: { "./*": "./src/*" },
      scripts: {
        generate: "prisma generate",
        build: "vite build",
        dev: "bun --watch src/index.ts",
        "dev:client": "vite",
        "migrate:deploy": "prisma migrate deploy",
        start: "bun src/index.ts",
        test: "bun --no-install --bun vitest --config ../../vitest.config.ts run src",
        "test:browser":
          "bun --no-install --bun vitest --config vitest.browser.config.ts run",
        "test:ci": "bun ../../scripts/ci/run-ci-test.ts",
        typecheck: "bun --no-install run tsrs --noEmit",
        lint: "oxlint-run . --max-warnings=0",
      },
      dependencies: sorted(dependencies),
      devDependencies: sorted({
        "@shepherdjerred/console-client": "workspace:*",
        "@shepherdjerred/console-ui": "workspace:*",
        "@shepherdjerred/ops-model": "workspace:*",
        "@shepherdjerred/oxlint-config": "workspace:*",
        "@shepherdjerred/test-postgres": "workspace:*",
        "@tanstack/react-query": CATALOG,
        "@tanstack/react-router": CATALOG,
        "@trpc/client": CATALOG,
        "@trpc/tanstack-react-query": CATALOG,
        "@types/bun": "1.4.5",
        "@types/react": CATALOG,
        "@types/react-dom": CATALOG,
        "@vitejs/plugin-react": CATALOG,
        "@vitest/browser-playwright": "5.1.2",
        "@vitest/coverage-istanbul": CATALOG,
        "lucide-react": CATALOG,
        playwright: "1.65.2",
        tsrs: CATALOG,
        typescript: CATALOG,
        vite: CATALOG,
        vitest: CATALOG,
      }),
    },
    undefined,
    2,
  )}\n`;
}

const CONSOLE_OXLINT_CONFIG = `import { recommended } from "@shepherdjerred/oxlint-config";

export default recommended({
  react: true,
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

const CONSOLE_TSCONFIG = `${JSON.stringify(
  {
    extends: "../../tsconfig.base.json",
    compilerOptions: {
      lib: ["ESNext", "DOM", "DOM.Iterable"],
      types: ["bun", "vite/client"],
      jsx: "react-jsx",
      noEmit: true,
    },
    include: [
      "src",
      "oxlint.config.ts",
      "prisma.config.ts",
      "vite.config.ts",
      "vitest.browser.config.ts",
    ],
  },
  undefined,
  2,
)}\n`;

function consoleViteConfig({ port }: ResolvedServiceScaffoldSpec): string {
  const serverPort = port ?? 7400;
  return `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: true },
  server: {
    host: "127.0.0.1",
    port: ${String(serverPort + 1)},
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:${String(serverPort)}",
      "/readyz": "http://127.0.0.1:${String(serverPort)}",
      "/metrics": "http://127.0.0.1:${String(serverPort)}",
      "/trpc": "http://127.0.0.1:${String(serverPort)}",
    },
  },
});
`;
}

const VITEST_BROWSER_CONFIG = `import { playwright } from "@vitest/browser-playwright";
import packageJson from "./package.json" with { type: "json" };
import { browserTestConfig } from "@shepherdjerred/console-ui/testing/browser-config.ts";

export default browserTestConfig(packageJson.name, playwright());
`;

export function consoleIndexHtml(title: string, entryPath: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1, viewport-fit=cover"
    />
    <meta name="color-scheme" content="light dark" />
    <meta
      name="theme-color"
      media="(prefers-color-scheme: light)"
      content="#ecede6"
    />
    <meta
      name="theme-color"
      media="(prefers-color-scheme: dark)"
      content="#111210"
    />
    <title>${escapeHtmlText(title)}</title>
    ${OPS_THEME_BOOTSTRAP_SCRIPT}
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${entryPath}"></script>
  </body>
</html>
`;
}

export function prismaSchemaSource(name: string): string {
  const modelName = `${servicePascalCase(name)}Record`;
  const tableName = `${name.replaceAll("-", "_")}_records`;
  return `generator client {
  provider     = "prisma-client"
  output       = "../generated/prisma"
  runtime      = "bun"
  moduleFormat = "esm"
}

datasource db {
  provider = "postgresql"
}

model ${modelName} {
  id        String   @id @default(uuid())
  key       String   @unique
  summary   String
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz(6)
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)

  @@map("${tableName}")
}
`;
}

export function initialMigrationSql(name: string): string {
  const tableName = `${name.replaceAll("-", "_")}_records`;
  return `-- Initial schema for ${name}
CREATE TABLE "${tableName}" (
  "id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "${tableName}_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "${tableName}_key_key" ON "${tableName}"("key");
`;
}

export function prismaConfigSource({
  name,
  port,
}: ResolvedServiceScaffoldSpec): string {
  const dbPort = (port ?? 7400) + 2;
  return `import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    url:
      process.env["DATABASE_URL"] ??
      "postgres://postgres@127.0.0.1:${String(dbPort)}/${name.replaceAll("-", "_")}",
  },
});
`;
}

export const DB_SOURCE = `import { PrismaPg } from "@prisma/adapter-pg";

/** The driver adapter the generated Prisma client takes for PostgreSQL. */
export function createDatabaseAdapter(connectionString: string): PrismaPg {
  return new PrismaPg({ connectionString });
}
`;

export const DB_TEST = `import { expect, test } from "vitest";
import { createDatabaseAdapter } from "./db.ts";

test("builds a PostgreSQL driver adapter without connecting", () => {
  const adapter = createDatabaseAdapter("postgres://postgres@127.0.0.1:1/x");
  expect(adapter.provider).toBe("postgres");
});
`;

function consoleRouterSource({
  name,
  title,
}: ResolvedServiceScaffoldSpec): string {
  return `import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { z } from "zod";

const { router, publicProcedure } = createConsoleTRPC<ConsoleTRPCContext>();

/** Shared tRPC contract consumed by the browser, toolkit, Temporal, and CI. */
export const appRouter = router({
  status: publicProcedure
    .input(z.object({ subject: z.string().min(1).optional() }))
    .query(({ input }) => ({
      service: ${JSON.stringify(name)},
      title: ${JSON.stringify(title)},
      message: \`Ready for \${input.subject ?? "operators"}\`,
    })),
});

export type AppRouter = typeof appRouter;
`;
}

function consoleServerSource({
  name,
  port,
  errors,
}: ResolvedServiceScaffoldSpec): string {
  return `import path from "node:path";
import {
${errors ? "  consoleErrorReportingFromEnv,\n" : ""}  createConsoleServer,
  LOOPBACK_PROXIES,
  tailscaleIdentity,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import { appRouter } from "./router.ts";

export type AppOptions = {
  /** A built client directory to serve; the API answers alone when unset. */
  readonly clientRoot?: string;
  readonly port?: number;
  readonly hostname?: string;
  readonly ready?: Readonly<Record<string, () => Promise<boolean>>>;
  readonly onShutdown?: () => Promise<void>;
};

const DEFAULT_CLIENT_ROOT = path.resolve(import.meta.dir, "../dist/client");

/** First-party console server built on \`@shepherdjerred/console-server\`. */
export function createApp(options: AppOptions = {}): ConsoleServer {
  return createConsoleServer({
    name: ${JSON.stringify(name)},
    port: options.port ?? ${String(port ?? 7400)},
    hostname: options.hostname ?? "0.0.0.0",
    identity: [tailscaleIdentity({ trustedProxies: LOOPBACK_PROXIES })],${errors ? "\n    errorReporting: consoleErrorReportingFromEnv()," : ""}
    trpc: {
      router: appRouter,
      createContext: ({ identity, requestId }) => ({ identity, requestId }),
    },
    ...(options.ready === undefined ? {} : { health: { ready: options.ready } }),
    ...(options.onShutdown === undefined ? {} : { onShutdown: options.onShutdown }),
    ...(options.clientRoot === undefined ? {} : { staticDir: options.clientRoot }),
  });
}

export function startServer(
  port: number,
  hostname: string,
  onShutdown?: () => Promise<void>,
) {
  const server = createApp({
    clientRoot: DEFAULT_CLIENT_ROOT,
    port,
    hostname,
    ...(onShutdown === undefined ? {} : { onShutdown }),
  });
  return server.start();
}
`;
}

function consoleServerTest({
  name,
  title,
}: ResolvedServiceScaffoldSpec): string {
  return `import { expect, test } from "vitest";
import { createApp } from "./server.ts";

test("reports liveness, readiness, and Prometheus metrics", async () => {
  const server = createApp();
  const health = await server.app.request("/healthz");
  expect(health.status).toBe(200);
  const ready = await server.app.request("/readyz");
  expect(ready.status).toBe(200);
  const metrics = await server.app.request("/metrics");
  expect(metrics.status).toBe(200);
});

test("answers status procedure over tRPC", async () => {
  const input = encodeURIComponent(JSON.stringify({ subject: "ops" }));
  const response = await createApp().app.request(\`/trpc/status?input=\${input}\`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    result: {
      data: {
        service: ${JSON.stringify(name)},
        title: ${JSON.stringify(title)},
        message: "Ready for ops",
      },
    },
  });
});

test("answers 404 for unknown API routes", async () => {
  const response = await createApp().app.request("/api/missing");
  expect(response.status).toBe(404);
});
`;
}

/** Every file the Bun console template creates or replaces under `packages/<name>`. */
export function consoleFiles(
  options: ResolvedServiceScaffoldSpec,
  errorsProject?: ErrorsProjectSeedInfo,
): Readonly<Record<string, string>> {
  const base = `packages/${options.name}`;
  return {
    [`${base}/package.json`]: consolePackageJson(options),
    [`${base}/oxlint.config.ts`]: CONSOLE_OXLINT_CONFIG,
    [`${base}/tsconfig.json`]: CONSOLE_TSCONFIG,
    [`${base}/vite.config.ts`]: consoleViteConfig(options),
    [`${base}/vitest.browser.config.ts`]: VITEST_BROWSER_CONFIG,
    [`${base}/index.html`]: consoleIndexHtml(
      options.title,
      "/src/client/main.tsx",
    ),
    [`${base}/prisma.config.ts`]: prismaConfigSource(options),
    [`${base}/prisma/schema.prisma`]: prismaSchemaSource(options.name),
    [`${base}/prisma/migrations/0001_init/migration.sql`]: initialMigrationSql(
      options.name,
    ),
    [`${base}/src/server.ts`]: consoleServerSource(options),
    [`${base}/src/server.test.ts`]: consoleServerTest(options),
    [`${base}/src/router.ts`]: consoleRouterSource(options),
    [`${base}/src/db.ts`]: DB_SOURCE,
    [`${base}/src/db.test.ts`]: DB_TEST,
    [`${base}/src/client/main.tsx`]: consoleMainSource(options, errorsProject),
    [`${base}/src/client/routes.tsx`]: consoleRoutesSource(options),
    [`${base}/src/client/routes.test.tsx`]: consoleRoutesTest(options),
    [`${base}/src/client/routes.browser.test.tsx`]: consoleBrowserTest(options),
    [`${base}/src/client/trpc.ts`]: consoleTrpcSource(options),
    [`${base}/src/client/conformance.test.ts`]: CONFORMANCE_TEST,
    [`${base}/src/client/conformance-allowlist.json`]:
      EMPTY_CONFORMANCE_ALLOWLIST,
  };
}
