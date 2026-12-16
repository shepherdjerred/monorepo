import type { ResolvedServiceScaffoldSpec } from "./schema.ts";

export type ScaffoldPlannedFile = {
  readonly path: string;
  readonly purpose: string;
};

export function moduleFilesToCreate(name: string): ScaffoldPlannedFile[] {
  const base = `packages/alert-dashboard/src/modules/${name}`;
  return [
    {
      path: `${base}/client.tsx`,
      purpose: "Hub ClientModule definition & lazy page export",
    },
    {
      path: `${base}/page.tsx`,
      purpose: "Module page using console-ui components",
    },
    { path: `${base}/server.ts`, purpose: "Hub ServerModule Hono API routes" },
    { path: `${base}/server.test.ts`, purpose: "Server module unit test" },
    {
      path: `${base}/conformance.test.ts`,
      purpose: "console-ui static conformance check",
    },
    {
      path: `${base}/page.browser.test.tsx`,
      purpose: "Vitest browser + axe accessibility test",
    },
    {
      path: `packages/alert-dashboard/architecture-fixtures/modules-${name}-imports-domain.ts`,
      purpose: "Negative architecture boundary fixture",
    },
  ];
}

export function moduleFilesToPatch(): ScaffoldPlannedFile[] {
  return [
    {
      path: "packages/alert-dashboard/architecture.config.ts",
      purpose: "Register module boundary in MODULE_IDS",
    },
    {
      path: "packages/alert-dashboard/src/client/modules.ts",
      purpose: "Register ClientModule in Hub composition root",
    },
    {
      path: "packages/alert-dashboard/src/client/router.tsx",
      purpose: "Mount typed route in Hub router",
    },
    {
      path: "packages/alert-dashboard/src/server/modules.ts",
      purpose: "Register ServerModule in Hub server composition root",
    },
  ];
}

function rustRuntimeFiles(
  pkg: string,
  kind: ResolvedServiceScaffoldSpec["kind"],
): ScaffoldPlannedFile[] {
  const files: ScaffoldPlannedFile[] = [
    {
      path: `${pkg}/Cargo.toml`,
      purpose: "Rust 2024 manifest with strict Clippy deny lints",
    },
    { path: `${pkg}/ci-tests.json`, purpose: "CI test runner config (cargo)" },
    {
      path: `${pkg}/turbo.json`,
      purpose: "Turbo task inputs excluding target/**",
    },
    {
      path: `${pkg}/src/main.rs`,
      purpose: "Axum 0.8 server with /healthz, /readyz, /metrics, and --smoke",
    },
  ];
  if (kind === "console") {
    files.push(
      {
        path: `${pkg}/oxlint.config.ts`,
        purpose: "Oxlint React configuration",
      },
      {
        path: `${pkg}/tsconfig.json`,
        purpose: "TypeScript config for Rust console client",
      },
      {
        path: `${pkg}/vite.config.ts`,
        purpose: "Vite client build configuration",
      },
      {
        path: `${pkg}/vitest.browser.config.ts`,
        purpose: "Vitest browser test configuration",
      },
      {
        path: `${pkg}/index.html`,
        purpose: "HTML entrypoint with ops-theme bootstrap",
      },
      {
        path: `${pkg}/client/main.tsx`,
        purpose: "React + TanStack Query/Router bootstrap",
      },
      {
        path: `${pkg}/client/routes.tsx`,
        purpose: "ConsoleShell + command palette routes",
      },
      {
        path: `${pkg}/client/routes.test.tsx`,
        purpose: "Client SSR smoke test",
      },
      {
        path: `${pkg}/client/routes.browser.test.tsx`,
        purpose: "Vitest browser + axe test",
      },
      {
        path: `${pkg}/client/conformance.test.ts`,
        purpose: "console-ui static conformance check",
      },
      {
        path: `${pkg}/client/conformance-allowlist.json`,
        purpose: "Empty zero-violation conformance allowlist",
      },
    );
  }
  return files;
}

function bunRuntimeFiles(
  pkg: string,
  spec: ResolvedServiceScaffoldSpec,
): ScaffoldPlannedFile[] {
  const files: ScaffoldPlannedFile[] = [
    {
      path: `${pkg}/oxlint.config.ts`,
      purpose: "Oxlint workspace configuration",
    },
    { path: `${pkg}/tsconfig.json`, purpose: "TypeScript configuration" },
    {
      path: `${pkg}/src/config.ts`,
      purpose: "Typed runtime configuration (@shepherdjerred/config)",
    },
    {
      path: `${pkg}/src/observability.ts`,
      purpose: "Flags, Errors, and OTel bootstrap",
    },
    { path: `${pkg}/src/index.ts`, purpose: "Server process entrypoint" },
    {
      path: `${pkg}/src/server.ts`,
      purpose: "HTTP server (/healthz, /readyz, /metrics)",
    },
    { path: `${pkg}/src/server.test.ts`, purpose: "HTTP server unit tests" },
  ];
  if (spec.kind === "worker") {
    files.push({
      path: `${pkg}/src/worker.ts`,
      purpose: "Temporal worker bootstrap and task loop",
    });
  }
  if (spec.database === "postgres") {
    files.push(
      {
        path: `${pkg}/prisma.config.ts`,
        purpose: "Prisma PostgreSQL datasource configuration",
      },
      {
        path: `${pkg}/prisma/schema.prisma`,
        purpose: "Clean PostgreSQL Prisma schema",
      },
      {
        path: `${pkg}/prisma/migrations/0001_init/migration.sql`,
        purpose: "Initial PostgreSQL migration",
      },
      { path: `${pkg}/src/db.ts`, purpose: "PostgreSQL Prisma driver adapter" },
      { path: `${pkg}/src/db.test.ts`, purpose: "Database adapter unit test" },
    );
  }
  if (spec.kind === "console") {
    files.push(
      {
        path: `${pkg}/vite.config.ts`,
        purpose: "Vite client build & dev proxy configuration",
      },
      {
        path: `${pkg}/vitest.browser.config.ts`,
        purpose: "Vitest browser test configuration",
      },
      {
        path: `${pkg}/index.html`,
        purpose: "HTML entrypoint with ops-theme bootstrap",
      },
      {
        path: `${pkg}/src/router.ts`,
        purpose: "tRPC router using console-server",
      },
      {
        path: `${pkg}/src/client/main.tsx`,
        purpose: "Console client bootstrap",
      },
      {
        path: `${pkg}/src/client/routes.tsx`,
        purpose: "ConsoleShell + command palette routes",
      },
      {
        path: `${pkg}/src/client/routes.test.tsx`,
        purpose: "SSR route smoke test",
      },
      {
        path: `${pkg}/src/client/routes.browser.test.tsx`,
        purpose: "Vitest browser + axe test",
      },
      { path: `${pkg}/src/client/trpc.ts`, purpose: "Typed tRPC React client" },
      {
        path: `${pkg}/src/client/conformance.test.ts`,
        purpose: "console-ui static conformance check",
      },
      {
        path: `${pkg}/src/client/conformance-allowlist.json`,
        purpose: "Empty zero-violation conformance allowlist",
      },
    );
  }
  return files;
}

export function hostedFilesToCreate(
  spec: ResolvedServiceScaffoldSpec,
): ScaffoldPlannedFile[] {
  const { name, kind, runtime } = spec;
  const pkg = `packages/${name}`;
  const cdk8s = "packages/homelab/src/cdk8s";
  const baseFiles: ScaffoldPlannedFile[] = [
    {
      path: `${pkg}/package.json`,
      purpose: "Workspace manifest with catalog: dependencies",
    },
    {
      path: `${pkg}/README.md`,
      purpose: "Package API & operational documentation",
    },
    {
      path: `${pkg}/Dockerfile`,
      purpose: "Multi-stage OCI image with smoke target",
    },
    {
      path: `${cdk8s}/src/resources/${name}/index.ts`,
      purpose: "FirstParty construct behind activation gate",
    },
    {
      path: `${cdk8s}/src/cdk8s-charts/${name}.ts`,
      purpose: "Prepared CDK8s chart entrypoint",
    },
    {
      path: `${cdk8s}/src/cdk8s-charts/${name}.test.ts`,
      purpose: "Prepared & activated chart synthesis tests",
    },
    {
      path: `${cdk8s}/src/resources/argo-applications/apps/${name}.ts`,
      purpose: "Gated Argo CD Application constructor",
    },
    {
      path: `${cdk8s}/helm/${name}/Chart.yaml`,
      purpose: "Helm chart manifest for Delivery publication",
    },
  ];
  return [
    ...baseFiles,
    ...(runtime === "rust"
      ? rustRuntimeFiles(pkg, kind)
      : bunRuntimeFiles(pkg, spec)),
  ];
}

export function hostedFilesToPatch(
  spec: ResolvedServiceScaffoldSpec,
): ScaffoldPlannedFile[] {
  const files: ScaffoldPlannedFile[] = [
    { path: "package.json", purpose: "Add workspace entry" },
    { path: "packages/README.md", purpose: "Add package inventory row" },
    {
      path: "packages/version-catalog/src/image-registry.json",
      purpose: "Register image visibility",
    },
    {
      path: "packages/ops-model/src/image-targets.json",
      purpose: "Register application image target",
    },
    { path: "docker-bake.json", purpose: "Regenerate Buildx Bake target" },
    {
      path: "ci/scripts/images/smoke-app-in-image.ts",
      purpose: "Register in-image smoke check",
    },
    {
      path: "packages/ops-model/catalog-document.json",
      purpose: "Declare prepared service & components",
    },
    {
      path: "packages/ops-model/services.json",
      purpose: "Regenerate ops service view",
    },
    {
      path: "scripts/checks/service-registration-exemptions.json",
      purpose: "Add prepared chartsWithoutRecipe exemption",
    },
    {
      path: "packages/homelab/src/cdk8s/src/setup-charts.ts",
      purpose: "Wire chart in setupCharts",
    },
    {
      path: "packages/homelab/src/cdk8s/src/cdk8s-charts/apps.ts",
      purpose: "Wire gated Argo Application",
    },
  ];
  if (spec.kind === "console") {
    files.push({
      path: "scripts/checks/console-stack-rules.ts",
      purpose: `Register console (${spec.runtime === "rust" ? "rust-client" : "typescript"}) in CONSOLES`,
    });
  }
  if (spec.errors) {
    files.push({
      path: "packages/errors/src/infrastructure/seed-projects.ts",
      purpose: "Register canonical first-party Errors project seed",
    });
  }
  if (spec.flags) {
    files.push(
      {
        path: "packages/feature-flags/src/deployments.ts",
        purpose: `Declare ${spec.name}/prod flag deployment`,
      },
      {
        path: "packages/feature-flags/src/managed-flag-inventory.json",
        purpose: `Add ${spec.name} managed flag namespace`,
      },
      {
        path: "scripts/generate/flag-usage-scopes.json",
        purpose: `Map ${spec.name} flag namespace to packages/${spec.name}`,
      },
    );
  }
  if (spec.database === "postgres" && spec.runtime === "bun") {
    files.push({
      path: "turbo.json",
      purpose: `Add @shepherdjerred/${spec.name}#generate to //#knip dependsOn`,
    });
  }
  return files;
}
