import { afterEach, describe, expect, test } from "vitest";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { format } from "oxfmt";
import { z } from "zod";
import { conformanceProblems } from "../../packages/console-ui/src/testing/conformance.ts";
import {
  ServiceScaffoldSpecSchema,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import { deviationsFor } from "../checks/check-console-stack.ts";
import {
  hostedFirstPartyServices,
  inventoryFindings,
} from "../checks/error-reporting.ts";
import { hasErrorReportingStartupCall } from "../checks/error-reporting/workloads.ts";
import { checkTraceEntryPoints } from "../checks/platform-conventions/gate-otel.ts";
import {
  findOccurrences,
  isScanned,
} from "../checks/single-owners/evaluate.ts";
import { RULES } from "../checks/single-owners/rules.ts";
import {
  formatChecklist,
  registrationFindings,
} from "../checks/service-registration.ts";
import {
  loadRegistrationInputs,
  parseBakeTargets,
} from "../checks/service-registration/inputs.ts";
import { FlagUsageScopesSchema } from "../generate/flag-usage.ts";
import { DEFAULT_BAKE_PATH } from "../../ci/scripts/images/bake/config.ts";
import {
  activateService,
  addCatalogEdges,
  bumpRevisionIdsForV2Paths,
} from "./new-service-activate.ts";
import { parseCliCommand, parseServiceOptions } from "./new-service-options.ts";
import { registrationEdits } from "./new-service-registrations.ts";
import {
  cliWrittenFiles,
  DOCKERHUB_SYNTH_OUTPUT,
  formatGeneratedFile,
  parseMissingEdgesFromCatalogOutput,
  postScaffoldCommands,
  scaffoldService,
} from "./new-service.ts";

/**
 * Clean-worktree round-trip verification for every supported scaffolder mode
 * (`module`, `console`, `web`, `worker`, Rust `web`/`worker`/`console`) and
 * mechanical `activate`. Every case runs inside an isolated temp copy of the
 * repository files touched by scaffolding and repository checks.
 */

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..", "..");
const TRACE_ENTRY_POINTS_PATH =
  "packages/homelab/src/cdk8s/src/fleet-policy/trace-entry-points.ts";
const HELM_ROOT = "packages/homelab/src/cdk8s/helm";
const RECIPE_ROOT = "packages/delivery/registrations/v2";

const MODULE: ResolvedServiceScaffoldSpec = ServiceScaffoldSpecSchema.parse({
  name: "fixture-runbooks",
  kind: "module",
  title: "Fixture runbooks",
});

const WEB: ResolvedServiceScaffoldSpec = ServiceScaffoldSpecSchema.parse({
  name: "fixture-notes",
  kind: "web",
  port: 7400,
  host: "fixture-notes",
  title: "Fixture notes",
});

const WORKER: ResolvedServiceScaffoldSpec = ServiceScaffoldSpecSchema.parse({
  name: "fixture-worker",
  kind: "worker",
  port: 7401,
  title: "Fixture worker",
});

const CONSOLE: ResolvedServiceScaffoldSpec = ServiceScaffoldSpecSchema.parse({
  name: "fixture-console",
  kind: "console",
  port: 7410,
  host: "fixture-console",
  title: "Fixture console",
});

const RUST_WEB: ResolvedServiceScaffoldSpec = ServiceScaffoldSpecSchema.parse({
  name: "fixture-rust-web",
  kind: "web",
  runtime: "rust",
  port: 7420,
  host: "fixture-rust-web",
  title: "Fixture rust web",
});

const RUST_WORKER: ResolvedServiceScaffoldSpec =
  ServiceScaffoldSpecSchema.parse({
    name: "fixture-rust-worker",
    kind: "worker",
    runtime: "rust",
    port: 7421,
    title: "Fixture rust worker",
  });

const RUST_CONSOLE: ResolvedServiceScaffoldSpec =
  ServiceScaffoldSpecSchema.parse({
    name: "fixture-rust-console",
    kind: "console",
    runtime: "rust",
    port: 7422,
    host: "fixture-rust-console",
    title: "Fixture rust console",
  });

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

async function glob(pattern: string, directory: string): Promise<string[]> {
  const files = await Array.fromAsync(
    new Bun.Glob(pattern).scan({
      cwd: path.join(REPOSITORY_ROOT, directory),
    }),
  );
  return files.map((file) => path.join(directory, file));
}

/** A temp copy of every file the scaffolder, activation, and repo checks touch. */
async function fixtureTree(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "new-service-"));
  temporaryDirectories.push(root);
  const bake = await Bun.file(
    path.join(REPOSITORY_ROOT, DEFAULT_BAKE_PATH),
  ).text();
  const files = new Set([
    DEFAULT_BAKE_PATH,
    ...registrationEdits(CONSOLE).map((edit) => edit.file),
    "packages/ops-model/services.json",
    "packages/homelab/src/platform-model.json",
    "scripts/checks/error-reporting-inventory.json",
    TRACE_ENTRY_POINTS_PATH,
    "packages/charts/Dockerfile",
    "packages/alert-dashboard/architecture.config.ts",
    "packages/alert-dashboard/src/client/modules.ts",
    "packages/alert-dashboard/src/client/router.tsx",
    "packages/alert-dashboard/src/server/modules.ts",
    ...[...parseBakeTargets(bake).values()].map((target) => target.dockerfile),
    ...(await glob("*/Chart.yaml", HELM_ROOT)),
    ...(await glob("**/recipe.json", RECIPE_ROOT)),
  ]);
  for (const file of files) {
    await cp(path.join(REPOSITORY_ROOT, file), path.join(root, file), {
      recursive: true,
    });
  }
  return root;
}

async function checklist(root: string): Promise<string> {
  return formatChecklist(
    registrationFindings(await loadRegistrationInputs(root)),
  );
}

async function rewrite(
  root: string,
  file: string,
  edit: (text: string) => string,
): Promise<void> {
  const target = path.join(root, file);
  const text = await Bun.file(target).text();
  const next = edit(text);
  expect(next, `${file} was not changed by the removal`).not.toBe(text);
  await Bun.write(target, next);
}

function withoutLines(matching: RegExp): (text: string) => string {
  return (text) =>
    text
      .split("\n")
      .filter((line) => !matching.test(line))
      .join("\n");
}

async function assertOxfmtClean(
  root: string,
  files: readonly string[],
  prefix: string,
): Promise<void> {
  const sources = files.filter(
    (file) => file.startsWith(prefix) && /\.(?:tsx?|json|html)$/u.test(file),
  );
  expect(sources.length).toBeGreaterThan(0);
  for (const file of sources) {
    const configured = path.join(REPOSITORY_ROOT, file);
    const text = await Bun.file(path.join(root, file)).text();
    const result = await format(configured, text, {
      printWidth: 80,
      sortPackageJson: false,
    });
    expect(result.errors, file).toEqual([]);
    expect(result.code, file).toBe(text);
  }
}

/** A new service must pass `check-single-owners` without an allowlist entry. */
async function assertSingleOwners(
  root: string,
  files: readonly string[],
  prefix: string,
): Promise<void> {
  const found = await Promise.all(
    files
      .filter((file) => file.startsWith(prefix) && isScanned(file))
      .map(async (file) =>
        findOccurrences(RULES, {
          path: file,
          text: await Bun.file(path.join(root, file)).text(),
        }),
      ),
  );
  expect(found.flat()).toEqual([]);
}

async function assertFlagScopeConsistency(
  root: string,
  serviceName: string,
): Promise<void> {
  const inventory = z
    .object({ namespaces: z.array(z.looseObject({ key: z.string() })) })
    .parse(
      await Bun.file(
        path.join(
          root,
          "packages/feature-flags/src/managed-flag-inventory.json",
        ),
      ).json(),
    );
  const scopes = FlagUsageScopesSchema.parse(
    await Bun.file(
      path.join(root, "scripts/generate/flag-usage-scopes.json"),
    ).json(),
  );
  expect(inventory.namespaces.some((ns) => ns.key === serviceName)).toBe(true);
  expect(scopes[serviceName]).toEqual([`packages/${serviceName}`]);
  const deployments = await Bun.file(
    path.join(root, "packages/feature-flags/src/deployments.ts"),
  ).text();
  expect(deployments).toContain(`id: "${serviceName}/prod"`);
}

async function assertConsoleStackClean(
  root: string,
  base: string,
  rule: {
    readonly id: string;
    readonly label: string;
    readonly kind: "typescript" | "rust-client";
  },
) {
  const manifest = z
    .object({
      name: z.string(),
      dependencies: z.record(z.string(), z.string()).optional(),
      devDependencies: z.record(z.string(), z.string()),
    })
    .parse(await Bun.file(path.join(root, base, "package.json")).json());
  const rootManifest = z
    .object({ catalog: z.record(z.string(), z.string()) })
    .parse(await Bun.file(path.join(REPOSITORY_ROOT, "package.json")).json());
  expect(
    deviationsFor(
      { ...rule, directory: base },
      manifest,
      new Map(Object.entries(rootManifest.catalog)),
    ),
  ).toEqual([]);
  return manifest;
}

describe("scaffoldService — hosted Bun & Rust round-trip", () => {
  test("the fixture tree is completely registered before scaffolding", async () => {
    expect(await checklist(await fixtureTree())).toBe("");
  });

  test.each([WEB, WORKER, CONSOLE, RUST_WEB, RUST_WORKER, RUST_CONSOLE])(
    "scaffolding $kind ($runtime) passes check-service-registration and flag scopes with zero manual edits",
    async (options) => {
      const root = await fixtureTree();
      const files = await scaffoldService(root, options);

      const inputs = await loadRegistrationInputs(root);
      expect(
        inputs.services.find((service) => service.id === options.name),
      ).toEqual({
        id: options.name,
        package: options.name,
        images: [options.name],
        charts: [options.name],
      });
      expect(formatChecklist(registrationFindings(inputs))).toBe("");

      expect(files).toEqual(
        expect.arrayContaining([
          "packages/version-catalog/src/image-registry.json",
          "packages/README.md",
          `packages/${options.name}/README.md`,
          `packages/${options.name}/Dockerfile`,
          `packages/${options.name}/package.json`,
          `${HELM_ROOT}/${options.name}/Chart.yaml`,
          `packages/homelab/src/cdk8s/src/cdk8s-charts/${options.name}.ts`,
          `packages/homelab/src/cdk8s/src/resources/${options.name}/index.ts`,
          `packages/homelab/src/cdk8s/src/resources/argo-applications/apps/${options.name}.ts`,
        ]),
      );
      expect(cliWrittenFiles(files, options.kind)).toContain(
        DOCKERHUB_SYNTH_OUTPUT,
      );
      expect(
        postScaffoldCommands("/repo", options.kind).map((step) =>
          step.command.join(" "),
        ),
      ).toEqual([
        "bun install",
        "bun run --cwd packages/homelab-cdktn synth",
        "bun run generate:catalog",
      ]);

      for (const file of files) {
        expect(await Bun.file(path.join(root, file)).exists(), file).toBe(true);
      }
      await assertOxfmtClean(root, files, `packages/${options.name}/`);
      await assertSingleOwners(root, files, `packages/${options.name}/`);
      await assertFlagScopeConsistency(root, options.name);

      const seedProjects = await Bun.file(
        path.join(root, "packages/errors/src/infrastructure/seed-projects.ts"),
      ).text();
      expect(seedProjects).toContain(`slug: "${options.name}"`);
    },
  );

  test("uses the matching CDK8s construct, hardening defaults, and activation gate", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, WEB);
    await scaffoldService(root, WORKER);

    const targets = parseBakeTargets(
      await Bun.file(path.join(root, DEFAULT_BAKE_PATH)).text(),
    );
    expect(targets.get(WEB.name)?.dockerfile).toBe(
      "packages/fixture-notes/Dockerfile",
    );
    expect(targets.get(WORKER.name)?.dockerfile).toBe(
      "packages/fixture-worker/Dockerfile",
    );

    const source = "packages/homelab/src/cdk8s/src";
    const read = async (file: string) =>
      Bun.file(path.join(root, source, file)).text();

    const web = await read("resources/fixture-notes/index.ts");
    expect(web).toContain("new FirstPartyWebService(");
    expect(web).toContain("export const FIXTURE_NOTES_ACTIVE = false;");
    expect(web).toContain("defineEndpoint(");
    expect(web).toContain("bunServerEnv(");
    expect(web).toContain("flagsEnv(");
    expect(web).toContain("automountServiceAccountToken: false");
    expect(web).toContain('name: "ndots"');
    expect(web).toContain('ready: "/readyz"');
    expect(web).toContain('probePath: "/readyz"');

    const webServer = await Bun.file(
      path.join(root, "packages/fixture-notes/src/server.ts"),
    ).text();
    expect(webServer).toContain('"/healthz"');
    expect(webServer).toContain('"/readyz"');
    expect(webServer).toContain('"/metrics"');

    const worker = await read("resources/fixture-worker/index.ts");
    expect(worker).toContain("new FirstPartyWorker(");
    expect(worker).not.toContain("tailscale");
    const workerEntry = await Bun.file(
      path.join(root, "packages/fixture-worker/src/worker.ts"),
    ).text();
    expect(workerEntry).toContain("startWorker");

    expect(await read("cdk8s-charts/fixture-notes.ts")).toContain(
      "if (!active) return closeActivationGate(chart);",
    );
    const application = await read(
      "resources/argo-applications/apps/fixture-notes.ts",
    );
    expect(application).toContain("if (!active) return;");
    expect(application).toContain("createFirstPartyApplication(chart, {");
  });

  test("only adds to the files that already exist", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, WEB);
    for (const { file } of registrationEdits(WEB)) {
      const original = await Bun.file(path.join(REPOSITORY_ROOT, file)).text();
      const edited = await Bun.file(path.join(root, file)).text();
      const before = original.split("\n");
      const after = edited.split("\n");
      let cursor = 0;
      const missing = before.filter((line) => {
        const found = after.findIndex(
          (candidate, index) =>
            index >= cursor && (candidate === line || candidate === `${line},`),
        );
        if (found === -1) return true;
        cursor = found + 1;
        return false;
      });
      expect(missing, file).toEqual([]);
      expect(after.length, file).toBeGreaterThan(before.length);
    }
  });

  test.each<[string, string, (text: string) => string, RegExp]>([
    [
      "image registry entry",
      "packages/version-catalog/src/image-registry.json",
      withoutLines(/"fixture-notes"/u),
      /\[ \] image:fixture-notes: add it to packages\/version-catalog\/src\/image-registry\.json/u,
    ],
    [
      "build target",
      "packages/ops-model/src/image-targets.json",
      (text) => {
        const policy = z
          .object({ applications: z.record(z.string(), z.string()) })
          .loose()
          .parse(JSON.parse(text));
        delete policy.applications["fixture-notes"];
        return JSON.stringify(policy);
      },
      /\[ \] image:fixture-notes: register it in packages\/ops-model\/src\/image-targets\.json/u,
    ],
    [
      "bake target",
      DEFAULT_BAKE_PATH,
      (text) => text.replace('"fixture-notes":', '"_fixture":'),
      /\[ \] image:fixture-notes: add target "fixture-notes" to docker-bake\.json/u,
    ],
    [
      "smoke stage",
      "packages/fixture-notes/Dockerfile",
      withoutLines(/ AS smoke$/u),
      /\[ \] image:fixture-notes: add a `smoke` stage to packages\/fixture-notes\/Dockerfile/u,
    ],
    [
      "in-image smoke command",
      "ci/scripts/images/smoke-app-in-image.ts",
      (text) => text.replace('  "fixture-notes": {', '  "fixture-other": {'),
      /\[ \] image:fixture-notes: add an in-image smoke command to ci\/scripts\/images\/smoke-app-in-image\.ts/u,
    ],
    [
      "root workspace",
      "package.json",
      withoutLines(/"packages\/fixture-notes"/u),
      /\[ \] package fixture-notes: add packages\/fixture-notes to the root package\.json workspaces/u,
    ],
    [
      "prepared-chart exemption",
      "scripts/checks/service-registration-exemptions.json",
      (text) =>
        text.replace('"fixture-notes": "prepared', '"fixture-gone": "prepared'),
      /\[ \] chart:fixture-notes: no recipe under packages\/delivery\/registrations\/v2 deploys it/u,
    ],
  ])(
    "the check asks for a missing %s",
    async (_piece, file, remove, expected) => {
      const root = await fixtureTree();
      await scaffoldService(root, WEB);
      await rewrite(root, file, remove);
      const found = await checklist(root);
      expect(found).toMatch(/^fixture-notes\n/mu);
      expect(found).toMatch(expected);
    },
  );

  test("the check asks for a missing Helm chart", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, WEB);
    await rm(path.join(root, HELM_ROOT, "fixture-notes/Chart.yaml"));
    expect(await checklist(root)).toBe(
      `fixture-notes\n  [ ] chart:fixture-notes: add ${HELM_ROOT}/fixture-notes/Chart.yaml`,
    );
  });
});

describe("scaffoldService — Hub module (--kind module)", () => {
  test("creates a conformant Hub module with zero new Docker/chart/catalog files", async () => {
    const root = await fixtureTree();
    const files = await scaffoldService(root, MODULE);

    expect(cliWrittenFiles(files, "module")).not.toContain(
      DOCKERHUB_SYNTH_OUTPUT,
    );
    expect(postScaffoldCommands("/repo", "module")).toEqual([]);
    expect(
      files.some(
        (file) =>
          file.includes("Dockerfile") ||
          file.includes("Chart.yaml") ||
          file.includes("catalog-document.json"),
      ),
    ).toBe(false);

    const modDir = "packages/alert-dashboard/src/modules/fixture-runbooks";
    expect(files).toEqual(
      expect.arrayContaining([
        `${modDir}/client.tsx`,
        `${modDir}/page.tsx`,
        `${modDir}/server.ts`,
        `${modDir}/server.test.ts`,
        `${modDir}/conformance.test.ts`,
        `${modDir}/page.browser.test.tsx`,
        "packages/alert-dashboard/architecture-fixtures/modules-fixture-runbooks-imports-domain.ts",
        "packages/alert-dashboard/architecture.config.ts",
        "packages/alert-dashboard/src/client/modules.ts",
        "packages/alert-dashboard/src/client/router.tsx",
        "packages/alert-dashboard/src/server/modules.ts",
      ]),
    );

    const arch = await Bun.file(
      path.join(root, "packages/alert-dashboard/architecture.config.ts"),
    ).text();
    expect(arch).toContain('"fixture-runbooks"');
    const router = await Bun.file(
      path.join(root, "packages/alert-dashboard/src/client/router.tsx"),
    ).text();
    expect(router).toContain("fixtureRunbooksRoute");

    await assertOxfmtClean(root, files, `${modDir}/`);
    expect(await conformanceProblems(path.join(root, modDir))).toEqual([]);
  });
});

describe("scaffoldService — Bun console (--kind console)", () => {
  test("meets console-stack, console-ui conformance, clean Prisma, and Dockerfile contract", async () => {
    const root = await fixtureTree();
    const files = await scaffoldService(root, CONSOLE);
    const base = "packages/fixture-console";
    const read = async (file: string) =>
      Bun.file(path.join(root, base, file)).text();

    expect(files).toEqual(
      expect.arrayContaining([
        `${base}/package.json`,
        `${base}/prisma/schema.prisma`,
        `${base}/prisma/migrations/0001_init/migration.sql`,
        `${base}/prisma.config.ts`,
        `${base}/vitest.browser.config.ts`,
        `${base}/src/client/conformance.test.ts`,
        `${base}/src/client/conformance-allowlist.json`,
        `${base}/src/client/routes.browser.test.tsx`,
        "scripts/checks/console-stack-rules.ts",
        "turbo.json",
      ]),
    );

    // Clean Prisma schema without throwaway Example model.
    const schema = await read("prisma/schema.prisma");
    expect(schema).toContain('provider = "postgresql"');
    expect(schema).not.toContain("model Example");

    // ConsoleShell + CommandPalette + zero eslint-disable comments.
    const routes = await read("src/client/routes.tsx");
    expect(routes).toContain("ConsoleShell");
    expect(routes).toContain("CommandPalette");
    expect(routes).toContain("  useHubHiddenConsoles();\n");
    expect(routes).not.toContain("eslint-disable");

    // Anti-FOUC ops-theme cookie bootstrap in index.html.
    expect(await read("index.html")).toContain("ops-theme");

    // Dockerfile runs prisma generate in build AND runtime stages + ARG VERSION.
    const dockerfile = await read("Dockerfile");
    expect(dockerfile).toContain("ARG VERSION=dev");
    expect(dockerfile).toContain("VITE_RELEASE");
    expect(dockerfile).toContain("bun run generate");
    expect(dockerfile).toContain(
      "CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate",
    );
    expect(dockerfile.split("FROM base AS runtime")[1]).toContain(
      "COPY --parents tsconfig.base.json ",
    );
    expect(dockerfile).toContain("packages/console-ui");

    // Console stack rules check + turbo //#knip dependency.
    const rulesText = await Bun.file(
      path.join(root, "scripts/checks/console-stack-rules.ts"),
    ).text();
    expect(rulesText).toContain('id: "fixture-console"');
    expect(rulesText).toContain('kind: "typescript"');
    expect(await Bun.file(path.join(root, "turbo.json")).text()).toContain(
      '"@shepherdjerred/fixture-console#generate"',
    );

    // Check console-stack deviations === [] and catalog: pin enforcement.
    const manifest = await assertConsoleStackClean(root, base, {
      id: "fixture-console",
      label: "Fixture console",
      kind: "typescript",
    });
    const rootManifest = z
      .object({ catalog: z.record(z.string(), z.string()) })
      .parse(await Bun.file(path.join(REPOSITORY_ROOT, "package.json")).json());
    const catalogMap = new Map(Object.entries(rootManifest.catalog));
    for (const [dep, version] of Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })) {
      if (catalogMap.has(dep)) {
        expect(version, `${dep} must use catalog:`).toBe("catalog:");
      }
    }

    // Zero console-ui conformance issues.
    expect(
      await conformanceProblems(path.join(root, base, "src/client")),
    ).toEqual([]);

    // Console server passes valid ConsoleServerOptions (`name`, `trpc.createContext`, `health.ready`, `staticDir`).
    const serverSource = await read("src/server.ts");
    expect(serverSource).toContain('name: "fixture-console"');
    expect(serverSource).toContain(
      "createContext: ({ identity, requestId }) => ({ identity, requestId })",
    );
    expect(serverSource).toContain("health: { ready: options.ready }");
    expect(serverSource).toContain("staticDir: options.clientRoot");
    expect(serverSource).not.toContain('service: "fixture-console"');
    expect(serverSource).not.toContain("registry: createConsoleRegistry");
    expect(serverSource).not.toContain("static: { root:");
    expect(await read("src/router.ts")).toContain(
      "createConsoleTRPC<ConsoleTRPCContext>()",
    );
  });

  test("safely encodes display titles containing quotes and HTML characters across templates", async () => {
    const title = `Bob's "Notes" & <Ops>`;
    const cases: readonly ResolvedServiceScaffoldSpec[] = [
      { ...MODULE, title },
      { ...CONSOLE, title },
      { ...RUST_CONSOLE, title },
    ];
    for (const spec of cases) {
      const root = await fixtureTree();
      const files = await scaffoldService(root, spec);
      for (const file of files) {
        if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
        const source = await Bun.file(path.join(root, file)).text();
        const transpiler = new Bun.Transpiler({
          loader: file.endsWith(".tsx") ? "tsx" : "ts",
        });
        expect(
          () => transpiler.transformSync(source),
          `${spec.kind}/${spec.runtime}: ${file} must parse cleanly`,
        ).not.toThrow();
      }
      if (spec.kind === "console") {
        const html = await Bun.file(
          path.join(root, `packages/${spec.name}/index.html`),
        ).text();
        expect(html).toContain(
          `<title>Bob's "Notes" &amp; &lt;Ops&gt;</title>`,
        );
      }
    }
  });
});

describe("scaffoldService — Rust runtime (--runtime rust)", () => {
  test("Rust console satisfies rust-client stack rules, Clippy deny lints, sccache Dockerfile, and conformance", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, RUST_CONSOLE);
    const base = "packages/fixture-rust-console";
    const read = async (file: string) =>
      Bun.file(path.join(root, base, file)).text();

    const cargo = await read("Cargo.toml");
    expect(cargo).toContain('edition = "2024"');
    expect(cargo).toContain('unsafe_code = "deny"');
    expect(cargo).toContain('unwrap_used = "deny"');
    expect(cargo).toContain('expect_used = "deny"');
    expect(cargo).toContain('panic = "deny"');

    expect(await read("client/routes.tsx")).toContain(
      "  useHubHiddenConsoles();\n",
    );

    const mainRs = await read("src/main.rs");
    expect(mainRs).toContain("--smoke");
    expect(mainRs).toContain('"/healthz"');
    expect(mainRs).toContain('"/readyz"');
    expect(mainRs).toContain('"/metrics"');

    expect(mainRs).toContain('["ERRORS_DSN", "BUGSINK_DSN"]');
    expect(mainRs).toContain(
      ".map(|dsn| dsn.trim().to_owned()).filter(|dsn| !dsn.is_empty())",
    );

    const dockerfile = await read("Dockerfile");
    expect(dockerfile).toContain("sccache");
    expect(dockerfile).toContain("debian:trixie-slim");
    expect(dockerfile).toContain("/usr/local/bin/fixture-rust-console --smoke");

    const ciTests = await read("ci-tests.json");
    expect(ciTests).toContain('"runner": "cargo"');
    expect(await read("turbo.json")).toContain('"!target/**"');

    const smokeScript = await Bun.file(
      path.join(root, "ci/scripts/images/smoke-app-in-image.ts"),
    ).text();
    expect(smokeScript).toContain(
      'command: "/usr/local/bin/fixture-rust-console --smoke"',
    );

    const rulesText = await Bun.file(
      path.join(root, "scripts/checks/console-stack-rules.ts"),
    ).text();
    expect(rulesText).toContain('id: "fixture-rust-console"');
    expect(rulesText).toContain('kind: "rust-client"');

    await assertConsoleStackClean(root, base, {
      id: "fixture-rust-console",
      label: "Fixture rust console",
      kind: "rust-client",
    });

    expect(await conformanceProblems(path.join(root, base, "client"))).toEqual(
      [],
    );
  });
});

describe("activateService — mechanical activation round-trip", () => {
  test("activates a prepared service and passes error-reporting inventory + revision bumping", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, CONSOLE);

    const result = await activateService(
      root,
      CONSOLE.name,
      formatGeneratedFile,
    );
    expect(result.host).toBe("fixture-console");
    expect(result.files).toEqual(
      expect.arrayContaining([
        "packages/homelab/src/cdk8s/src/resources/fixture-console/index.ts",
        "packages/ops-model/catalog-document.json",
        "packages/ops-model/services.json",
        "packages/homelab/src/platform-model.json",
        "scripts/checks/service-registration-exemptions.json",
        "scripts/checks/error-reporting-inventory.json",
        "packages/delivery/registrations/ordinary/fixture-console/environment.json",
        "packages/delivery/registrations/ordinary/fixture-console/pipeline.json",
      ]),
    );

    const resource = await Bun.file(
      path.join(
        root,
        "packages/homelab/src/cdk8s/src/resources/fixture-console/index.ts",
      ),
    ).text();
    expect(resource).toContain("export const FIXTURE_CONSOLE_ACTIVE = true;");
    expect(resource).toContain('host: tailnetService("fixture-console")');
    expect(resource).toContain('from "homelab/src/platform-model.ts"');

    const platformModel = z
      .object({
        tailnetServices: z.array(z.looseObject({ host: z.string() })),
      })
      .parse(
        await Bun.file(
          path.join(root, "packages/homelab/src/platform-model.json"),
        ).json(),
      );
    expect(
      platformModel.tailnetServices.some((s) => s.host === "fixture-console"),
    ).toBe(true);

    const exemptions = z
      .object({ chartsWithoutRecipe: z.record(z.string(), z.string()) })
      .parse(
        await Bun.file(
          path.join(
            root,
            "scripts/checks/service-registration-exemptions.json",
          ),
        ).json(),
      );
    expect(exemptions.chartsWithoutRecipe["fixture-console"]).toBeUndefined();

    // Error-reporting inventory check: activated service has 0 errors and 0 gaps!
    const catalogRaw = z
      .object({
        services: z.array(
          z.object({
            id: z.string(),
            lifecycle: z.string(),
            components: z.array(
              z.object({ name: z.string(), producer: z.string() }),
            ),
          }),
        ),
        environments: z.array(z.object({ id: z.string() })),
      })
      .parse(
        await Bun.file(
          path.join(root, "packages/ops-model/catalog-document.json"),
        ).json(),
      );
    const inventoryRaw = z
      .record(z.string(), z.unknown())
      .parse(
        await Bun.file(
          path.join(root, "scripts/checks/error-reporting-inventory.json"),
        ).json(),
      );
    expect(hostedFirstPartyServices(catalogRaw)).toContain("fixture-console");
    const entry = z
      .strictObject({
        kind: z.literal("components"),
        components: z.record(
          z.string(),
          z.strictObject({
            kind: z.literal("project"),
            project: z.string(),
            source: z.string(),
          }),
        ),
      })
      .parse(inventoryRaw["fixture-console"]);
    const findings = inventoryFindings(
      ["fixture-console"],
      { "fixture-console": entry },
      new Set(["fixture-console"]),
      (source) => source === "packages/fixture-console/src/observability.ts",
    );
    expect(findings).toEqual({ errors: [], gaps: [] });

    // Edge insertion + missing edge parser + immutable v2 revision bumping.
    const catalogText = await Bun.file(
      path.join(root, "packages/ops-model/catalog-document.json"),
    ).text();
    const parsedEdges = parseMissingEdgesFromCatalogOutput(
      'missing edge: { dependent: "fixture-console/prod", prerequisite: "argocd/prod", rule: "any-accepted" }',
    );
    expect(parsedEdges).toEqual([
      {
        dependent: "fixture-console/prod",
        prerequisite: "argocd/prod",
        rule: "any-accepted",
      },
    ]);
    expect(
      parseMissingEdgesFromCatalogOutput(
        [
          "    {",
          '-     "dependent": "fixture-console/prod",',
          '-     "prerequisite": "argocd/prod",',
          '-     "rule": "any-accepted",',
          "-   },",
          "-   {",
        ].join("\n"),
      ),
    ).toEqual(parsedEdges);
    const withEdge = addCatalogEdges(catalogText, parsedEdges);
    expect(withEdge.added).toBe(1);
    expect(addCatalogEdges(withEdge.text, parsedEdges).added).toBe(0);

    const bumped = bumpRevisionIdsForV2Paths(withEdge.text, [
      "packages/delivery/registrations/v2/fixture-console/prod/configuration.json",
    ]);
    expect(bumped.bumped).toEqual([
      "fixture-console/prod/1 -> fixture-console/prod/2",
    ]);
  });
});

describe("activateService — trace entry point", () => {
  test.each([
    [CONSOLE, "src/index.ts"],
    [WORKER, "src/index.ts"],
    [RUST_WEB, "src/main.rs"],
  ])("names the file $name starts", async (options, source) => {
    const root = await fixtureTree();
    const file = path.join(root, TRACE_ENTRY_POINTS_PATH);
    const before = await Bun.file(file).text();
    await scaffoldService(root, options);
    expect(await Bun.file(file).text()).toBe(before);

    const { files } = await activateService(
      root,
      options.name,
      formatGeneratedFile,
    );
    expect(files).toContain(TRACE_ENTRY_POINTS_PATH);
    const entry = `packages/${options.name}/${source}`;
    const after = await Bun.file(file).text();
    const added = after
      .split("\n")
      .filter((line) => !before.split("\n").includes(line));
    expect(added).toEqual([`  ["${options.name}", "${entry}"],`]);
    const { misnamed } = await checkTraceEntryPoints(
      root,
      new Map([[options.name, entry]]),
    );
    expect(misnamed).toEqual([]);
  });

  test("leaves the list alone when the service exports no traces", async () => {
    const root = await fixtureTree();
    const untraced = { ...WORKER, otel: false };
    await scaffoldService(root, untraced);
    const { files } = await activateService(
      root,
      untraced.name,
      formatGeneratedFile,
    );
    expect(files).not.toContain(TRACE_ENTRY_POINTS_PATH);
  });
});

describe("scaffoldService collisions and pre-provisioned images", () => {
  test("refuses existing services and images already registered elsewhere", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, WEB);
    const catalog = path.join(root, "packages/ops-model/catalog-document.json");
    const before = await Bun.file(catalog).text();
    await expect(scaffoldService(root, WEB)).rejects.toThrow("already exists");

    await expect(
      scaffoldService(root, {
        ...WORKER,
        name: "windows-cross-compiler-winui",
      }),
    ).rejects.toThrow(
      "image-registry.json already declares windows-cross-compiler-winui",
    );
    await expect(
      scaffoldService(root, { ...WORKER, name: "ci-base" }),
    ).rejects.toThrow("already declares image:ci-base");
    expect(await Bun.file(catalog).text()).toBe(before);
    expect(
      await Bun.file(path.join(root, "packages/ci-base/package.json")).exists(),
    ).toBe(false);
  });

  test("reuses a pre-provisioned private image", async () => {
    const RegistryDoc = z.looseObject({
      images: z.array(
        z.looseObject({ name: z.string(), visibility: z.string() }),
      ),
    });
    const ExemptionsDoc = z.looseObject({
      pendingPrivateImages: z.record(z.string(), z.string()),
    });

    const preprovRoot = await fixtureTree();
    await rewrite(
      preprovRoot,
      "packages/version-catalog/src/image-registry.json",
      (text) => {
        const parsed = RegistryDoc.parse(JSON.parse(text));
        parsed.images.push({ name: WEB.name, visibility: "private" });
        return JSON.stringify(parsed, undefined, 2);
      },
    );
    await rewrite(
      preprovRoot,
      "scripts/checks/service-registration-exemptions.json",
      (text) => {
        const parsed = ExemptionsDoc.parse(JSON.parse(text));
        parsed.pendingPrivateImages[WEB.name] = "pre-provisioned";
        return JSON.stringify(parsed, undefined, 2);
      },
    );
    expect(await checklist(preprovRoot)).toBe("");
    await scaffoldService(preprovRoot, WEB);
    expect(await checklist(preprovRoot)).toBe("");
    const updatedExemptions = ExemptionsDoc.parse(
      await Bun.file(
        path.join(
          preprovRoot,
          "scripts/checks/service-registration-exemptions.json",
        ),
      ).json(),
    );
    expect(updatedExemptions.pendingPrivateImages[WEB.name]).toBeUndefined();
  });
});

describe("parseCliCommand and parseServiceOptions", () => {
  test("parses module, console, web, worker, rust, legacy --console, and --activate", () => {
    expect(
      parseServiceOptions(["--name", "runbooks", "--kind", "module"]),
    ).toMatchObject({
      name: "runbooks",
      kind: "module",
      runtime: "bun",
      database: "none",
      flags: false,
      errors: false,
      otel: false,
    });

    expect(
      parseServiceOptions(
        "--name fixture-notes --kind web --port 7400 --host notes".split(" "),
      ),
    ).toMatchObject({
      name: "fixture-notes",
      kind: "web",
      runtime: "bun",
      port: 7400,
      smokePort: 17_400,
      host: "notes",
      flags: true,
      errors: true,
      otel: true,
    });

    expect(
      parseServiceOptions([
        "--name=fixture-console",
        "--kind=web",
        "--port=7410",
        "--host=fixture-console",
        "--title=Fixture console",
        "--console",
      ]),
    ).toEqual(CONSOLE);

    expect(
      parseServiceOptions([
        "--name",
        "blob-ui",
        "--kind",
        "console",
        "--runtime",
        "rust",
        "--port",
        "7492",
        "--host",
        "blob-ui",
      ]),
    ).toMatchObject({
      name: "blob-ui",
      kind: "console",
      runtime: "rust",
      database: "none",
    });

    expect(
      parseCliCommand(["--activate", "fixture-notes", "--dry-run"]),
    ).toEqual({
      action: "activate",
      name: "fixture-notes",
      dryRun: true,
      json: false,
    });
  });

  test.each([
    ["--name notes --kind worker --port 7400 --console", "--console applies"],
    ["--name runbooks --kind module --runtime rust", "require runtime bun"],
    ["--kind web --port 7400 --host notes", "--name is required"],
    ["--name Bad_Name --kind web --port 7400 --host notes", "kebab-name"],
    ["--name notes --kind job --port 7400", "--kind must be"],
    ["--name notes --kind web --port 80 --host notes", "1024"],
    ["--name notes --kind web --port 60000 --host notes", "55535"],
    ["--name notes --kind web --port 7400", "host"],
    ["--name notes --kind worker --port 7400 --host notes", "no ingress"],
    ["--name notes --kind web --port 7400 --host Notes.example", "host"],
  ])("rejects %s", (argv, message) => {
    expect(() => parseServiceOptions(argv.split(" "))).toThrow(message);
  });

  test("wires server and browser Errors reporting by default on scaffolded services", async () => {
    const root = await fixtureTree();
    await scaffoldService(root, CONSOLE);

    const serverSource = await Bun.file(
      path.join(root, `packages/${CONSOLE.name}/src/server.ts`),
    ).text();
    const browserSource = await Bun.file(
      path.join(root, `packages/${CONSOLE.name}/src/client/main.tsx`),
    ).text();
    const obsSource = await Bun.file(
      path.join(root, `packages/${CONSOLE.name}/src/observability.ts`),
    ).text();

    expect(serverSource).toContain(
      "errorReporting: consoleErrorReportingFromEnv()",
    );
    expect(browserSource).toContain("initStaticBrowserErrors(");
    expect(browserSource).toContain("@logging.sjer.red/");
    expect(hasErrorReportingStartupCall(serverSource)).toBe(true);
    expect(hasErrorReportingStartupCall(browserSource)).toBe(true);
    expect(hasErrorReportingStartupCall(obsSource)).toBe(true);
  });
});
