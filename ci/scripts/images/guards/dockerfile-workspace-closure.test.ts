import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, onTestFinished, test } from "vitest";
import { CATALOG_CORE } from "../../../../packages/ops-model/src/delivery-catalog/core.ts";
import { SERVICE_CATALOG } from "../../../../packages/ops-model/src/catalog.ts";
import { publicationOwners } from "../../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import { inspectApplicationCopies } from "./check-image-workspace-copies.ts";
import {
  parseDockerfileStages,
  parseWorkspaceManifestFilters,
} from "./dockerfile-stage-entrypoints.ts";
import {
  checkDockerfileWorkspaceCopies,
  checkImageCatalogRegistration,
} from "./dockerfile-workspace-closure.ts";
import {
  APPLICATION_IMAGE_TARGETS,
  INFRASTRUCTURE_IMAGE_TARGETS,
} from "../image-targets.ts";
import {
  loadWorkspaceGraph,
  type WorkspaceGraph,
} from "./workspace-import-graph.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
// One pass over every application Dockerfile's import graph takes ~1-2s alone,
// so give it headroom beyond Vitest's 5s default under parallel CI load.
const GUARD_TIMEOUT_MS = 30_000;

const repoGraphPromise: Promise<WorkspaceGraph> = loadWorkspaceGraph(REPO_ROOT);

describe("static Dockerfile workspace-copy guard (live Dockerfiles)", () => {
  test(
    "every application and upstream Dockerfile copies all build and runtime workspace imports",
    async () => {
      const graph = await repoGraphPromise;
      const { reports, violations } = await inspectApplicationCopies(graph);

      expect(reports.size).toBeGreaterThanOrEqual(25);
      expect(violations).toEqual([]);

      // Non-vacuous proof: the live graph traces the exact packages behind
      // recurring main-only packaging incidents.
      expect(
        reports
          .get("storm-stats")
          ?.buildChecks.flatMap((check) => check.reachableWorkspaces),
      ).toContain("@shepherdjerred/loaded");
      expect(
        reports
          .get("charts")
          ?.buildChecks.flatMap((check) => check.reachableWorkspaces),
      ).toContain("@shepherdjerred/console-client");
      expect(
        reports
          .get("ci-cache")
          ?.buildChecks.flatMap((check) => check.reachableWorkspaces),
      ).toContain("@shepherdjerred/console-client");
      expect(
        reports
          .get("flags")
          ?.buildChecks.flatMap((check) => check.reachableWorkspaces),
      ).toContain("@shepherdjerred/console-server");
      expect(
        reports
          .get("errors")
          ?.buildChecks.flatMap((check) => check.reachableWorkspaces),
      ).toContain("@shepherdjerred/ops-model");
      expect(
        reports.get("temporal-worker")?.runtimeCheck?.reachableWorkspaces,
      ).toContain("@shepherdjerred/incidents");
      expect(
        reports.get("temporal-worker")?.buildChecks.map(({ stage }) => stage),
      ).toEqual(
        expect.arrayContaining(["build", "toolkit-build", "workflow-bundles"]),
      );
    },
    GUARD_TIMEOUT_MS,
  );

  test.each(["finance", "mailbox"])(
    "requires the shared tsconfig before %s generates a Prisma client in a runtime stage",
    async (name) => {
      const graph = await repoGraphPromise;
      const dockerfilePath = `packages/${name}/Dockerfile`;
      const check = async (dockerfileText: string) => {
        const { violations } = await checkDockerfileWorkspaceCopies({
          dockerfilePath,
          dockerfileText,
          graph,
        });
        return violations;
      };
      const broken = [
        "FROM oven/bun:1.5.0 AS base",
        "WORKDIR /app",
        "FROM base AS manifests",
        `RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure '@shepherdjerred/${name}'`,
        "FROM base AS build",
        `COPY --parents tsconfig.base.json packages/${name} ./`,
        "FROM base AS runtime",
        `COPY --parents packages/${name} ./`,
        `RUN cd packages/${name} && bunx --no-install --trust prisma generate`,
        "FROM runtime AS smoke",
        `RUN /usr/local/bin/${name} --smoke`,
      ].join("\n");
      const missing = [
        `${dockerfilePath} [stage runtime]: missing COPY for tsconfig.base.json extended by packages/${name}/tsconfig.json before prisma generate`,
      ];
      expect(await check(broken)).toEqual(missing);
      const copy = "COPY --parents tsconfig.base.json ./";
      expect(
        await check(
          broken.replace(
            "FROM runtime AS smoke",
            `${copy}\nFROM runtime AS smoke`,
          ),
        ),
      ).toEqual(missing);
      expect(
        await check(broken.replace("WORKDIR /app", `WORKDIR /app\n${copy}`)),
      ).toEqual([]);
    },
  );

  test.each([
    {
      name: "INC-4 storm-stats missing packages/loaded in client-build",
      dockerfile: "packages/storm-stats/Dockerfile",
      removedPath: "packages/loaded",
      expectedStage: "client-build",
    },
    {
      name: "INC-14 charts missing packages/console-client in client-build",
      dockerfile: "packages/charts/Dockerfile",
      removedPath: "packages/console-client",
      expectedStage: "client-build",
    },
    {
      name: "INC-21 flags missing packages/console-server in build",
      dockerfile: "packages/flags/Dockerfile",
      removedPath: "packages/console-server",
      expectedStage: "build",
    },
    {
      name: "Nov 28 errors missing packages/ops-model in build",
      dockerfile: "packages/errors/Dockerfile",
      removedPath: "packages/ops-model",
      expectedStage: "build",
    },
    {
      name: "Temporal toolkit missing packages/llm-policy after a prefixed install",
      dockerfile: "packages/temporal/Dockerfile",
      removedPath: "packages/llm-policy",
      expectedStage: "toolkit-build",
    },
    {
      name: "Nov 28 temporal-worker missing packages/incidents in runtime",
      dockerfile: "packages/temporal/Dockerfile",
      removedPath: "packages/incidents",
      expectedStage: "runtime",
    },
  ])(
    "catches regression: $name",
    async ({ dockerfile, removedPath, expectedStage }) => {
      const graph = await repoGraphPromise;
      const original = await Bun.file(
        nodePath.join(REPO_ROOT, dockerfile),
      ).text();
      const broken = original.replaceAll(removedPath, "packages/unused-noop");
      expect(broken).not.toBe(original);

      const report = await checkDockerfileWorkspaceCopies({
        dockerfilePath: dockerfile,
        dockerfileText: broken,
        graph,
      });
      expect(
        report.violations.some(
          (line) =>
            line.includes(dockerfile) &&
            line.includes(`[stage ${expectedStage}]`) &&
            line.includes(removedPath),
        ),
        report.violations.join("\n"),
      ).toBe(true);
    },
  );
});

async function writeWorkspaces(root: string) {
  const put = (file: string, content: string) =>
    Bun.write(nodePath.join(root, file), content);
  const json = (file: string, value: unknown) =>
    put(file, JSON.stringify(value));
  await json("package.json", {
    name: "synthetic-monorepo",
    private: true,
    workspaces: ["packages/svc", "packages/lib", "packages/dev-only"],
  });
  await json("packages/lib/package.json", {
    name: "@demo/lib",
    exports: { ".": "./src/index.ts", "./contract": "./src/contract.ts" },
    devDependencies: { "@demo/dev-only": "workspace:*" },
  });
  await json("packages/dev-only/package.json", {
    name: "@demo/dev-only",
    exports: { ".": "./src/index.ts" },
  });
  await put("packages/lib/src/index.ts", "export const greeting = 'hello';\n");
  await put(
    "packages/dev-only/src/index.ts",
    "export const devFlag = true;\nexport type Id = string;\n",
  );
  await json("packages/svc/package.json", {
    name: "@demo/svc",
    scripts: { build: "bun build src/index.ts --outdir dist" },
    dependencies: { "@demo/lib": "workspace:*" },
    devDependencies: { "@demo/dev-only": "workspace:*" },
  });
  return put;
}

describe("Dockerfile install filters and inheritance", () => {
  test("requires install filters in the build stage's own lineage", async () => {
    const root = await mkdtemp(nodePath.join(tmpdir(), "inherited-install-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const put = await writeWorkspaces(root);
    await put("packages/svc/src/index.ts", 'import "@demo/lib";');
    const graph = await loadWorkspaceGraph(root);
    const check = (...instructions: string[]) =>
      checkDockerfileWorkspaceCopies({
        graph,
        dockerfilePath: "Dockerfile",
        dockerfileText: [
          "FROM oven/bun AS base",
          "FROM base AS manifests",
          "RUN bun workspace-manifests.ts /workspace /closure @demo/svc",
          "FROM base AS sibling",
          "RUN bun install --filter @demo/svc",
          "FROM base AS deps",
          ...instructions,
          "FROM deps AS sources",
          "COPY --parents packages/svc ./",
          "WORKDIR /app/packages/svc",
          "FROM sources AS compile",
          "RUN bun run build",
        ].join("\n"),
      });
    const install = `RUN FIRST='two words' XDG_CACHE_HOME=/out/cache bun install --filter "@demo/svc"`;
    const broken = await check(install);
    expect(broken.buildChecks).toEqual([
      { stage: "compile", entryCount: 1, reachableWorkspaces: ["@demo/lib"] },
    ]);
    expect(broken.violations).toEqual([
      expect.stringContaining("missing COPY for @demo/lib"),
    ]);
    const copy = "COPY --parents packages/lib ./";
    const valid = await check(install, copy);
    expect(valid.violations).toEqual([]);
    for (const line of [
      "RUN bun install",
      "RUN echo bun install --filter @demo/svc",
    ]) {
      const unfiltered = await check(line, copy);
      expect(unfiltered.violations).toEqual([
        expect.stringContaining("[stage compile]: no bun install filters"),
      ]);
    }
  });

  test("only an earlier install or copied production install can supply a build", async () => {
    const root = await mkdtemp(nodePath.join(tmpdir(), "copied-install-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const put = await writeWorkspaces(root);
    await put("packages/svc/src/index.ts", 'import "@demo/dev-only";');
    const graph = await loadWorkspaceGraph(root);
    const check = async (...lines: string[]) => {
      const report = await checkDockerfileWorkspaceCopies({
        graph,
        dockerfilePath: "Dockerfile",
        dockerfileText: [
          "FROM oven/bun AS base",
          "FROM base AS manifests",
          "RUN bun workspace-manifests.ts /workspace /closure @demo/svc",
          "FROM base AS prod-deps",
          "RUN bun install --production --filter @demo/svc",
          "FROM base AS runtime",
          "COPY --parents packages/svc packages/dev-only ./",
          ...lines,
        ].join("\n"),
      });
      return report.violations;
    };
    const copy = "COPY --from=prod-deps /app/ /app/";
    const install = "RUN bun install --filter @demo/svc";
    const build = "RUN bun packages/svc/src/index.ts";
    const missing = [expect.stringContaining("no bun install filters")];
    expect(await check(build, copy)).toEqual(missing);
    expect(await check(build, install)).toEqual(missing);
    expect(
      await check("COPY --from=prod-deps /app/package.json ./", build),
    ).toEqual(missing);
    expect(await check(copy, build)).toEqual([
      expect.stringContaining("missing from production workspace closure"),
    ]);
    expect(await check(`${install} && bun packages/svc/src/index.ts`)).toEqual(
      [],
    );
  });
});

describe("Bun AOT workspace types", () => {
  test("AOT needs a direct import's declarations built before compilation", async () => {
    const root = await mkdtemp(nodePath.join(tmpdir(), "aot-exports-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const put = await writeWorkspaces(root);
    await put(
      "packages/lib/package.json",
      JSON.stringify({
        name: "@demo/lib",
        scripts: { build: "tsc -p tsconfig.build.json" },
        exports: {
          ".": {
            bun: "./src/index.ts",
            types: "./dist/index.d.ts",
            default: "./dist/index.js",
          },
        },
      }),
    );
    const dependency =
      'import { greeting } from "@demo/lib"; console.log(greeting);';
    await put("packages/svc/src/index.ts", 'import "./worker.ts";');
    await put("packages/svc/src/worker.ts", dependency);
    await put("packages/svc/src/other.ts", 'import "@demo/dev-only";');
    await put("packages/dev-only/src/index.ts", dependency);
    const graph = await loadWorkspaceGraph(root);
    const check = async (...lines: string[]) => {
      const report = await checkDockerfileWorkspaceCopies({
        graph,
        dockerfilePath: "packages/svc/Dockerfile",
        dockerfileText: [
          "FROM oven/bun AS base",
          "WORKDIR /app",
          "FROM base AS manifests",
          "RUN bun workspace-manifests.ts /workspace /closure @demo/svc",
          "FROM base AS deps",
          "RUN bun install --filter @demo/svc",
          "FROM deps AS sources",
          "COPY --parents packages/svc packages/lib packages/dev-only ./",
          ...lines,
        ].join("\n"),
      });
      return report.violations;
    };
    const build = "cd packages/lib && bun run build";
    const compile = "bun build --compile --aot packages/svc/src/index.ts";
    const run = `RUN ${compile}`;
    const child = "FROM sources AS build";
    const missing = expect.stringContaining("packages/lib/dist/index.d.ts");
    expect(await check(run)).toContainEqual(missing);
    expect(await check(run, `RUN ${build}`)).toContainEqual(missing);
    expect(await check(`${run} && ${build}`)).toContainEqual(missing);
    expect(await check(`RUN ${build}`, child, run)).toEqual([]);
    expect(
      await check("FROM sources AS sibling", `RUN ${build}`, child, run),
    ).toContainEqual(missing);
    expect(await check(`RUN ${build} && cd /app && ${compile}`)).toEqual([]);
    expect(
      await check(`RUN (${build}) && (cd packages/svc && bun run build)`, run),
    ).toEqual([]);
    expect(await check(run.replace(" --aot", ""))).toEqual([]);
    expect(await check(run.replace("index.ts", "other.ts"))).toEqual([]);
  });

  test("AOT needs the relative router type behind a copied workspace contract", async () => {
    const root = await mkdtemp(nodePath.join(tmpdir(), "aot-router-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const put = await writeWorkspaces(root);
    const router = "packages/lib/src/router.ts";
    await put(router, "export type Router = { version: number };");
    await put("packages/lib/src/runtime.ts", "export const tag = 1;");
    await put(
      "packages/lib/src/contract.ts",
      [
        'import type { Router } from "./router.ts";',
        'export { tag } from "./runtime.ts";',
        "export type Client = Router & { readonly client?: never };",
      ].join("\n"),
    );
    await put(
      "packages/svc/src/index.ts",
      'import type { Client } from "@demo/lib/contract"; export type App = Client;',
    );
    const graph = await loadWorkspaceGraph(root);
    const check = async (...lines: string[]) => {
      const report = await checkDockerfileWorkspaceCopies({
        graph,
        dockerfilePath: "Dockerfile",
        dockerfileText: [
          "FROM oven/bun AS manifests",
          "RUN bun workspace-manifests.ts /workspace /closure @demo/svc",
          "FROM oven/bun AS deps",
          "RUN bun install --filter @demo/svc",
          "FROM deps AS worker",
          "COPY --parents packages/svc packages/lib/src/contract.ts ./",
          ...lines,
        ].join("\n"),
      });
      return report.violations;
    };
    const run = "RUN bun build --compile --aot packages/svc/src/index.ts";
    const copy = `COPY --parents ${router} ./`;
    expect(await check(run, copy)).toEqual([
      `Dockerfile [stage worker]: missing COPY for ${router} before Bun AOT, imported by packages/lib/src/contract.ts via "./router.ts"`,
    ]);
    expect(await check(copy, run)).toEqual([]);
    expect(await check(run.replace(" --aot", ""))).toEqual([]);
  });

  test.each(["type { Id }", "{ type Id }"])(
    "AOT needs %s at the compile step, without tracing types recursively",
    async (binding) => {
      const root = await mkdtemp(nodePath.join(tmpdir(), "aot-copies-"));
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      const put = await writeWorkspaces(root);
      const contract = "packages/lib/src/contract.ts";
      await put(contract, 'export type { Id } from "@demo/dev-only";');
      await put("packages/svc/src/index.ts", 'await import("./worker.ts");');
      await put(
        "packages/svc/src/worker.ts",
        `import { greeting } from "@demo/lib";
import ${binding} from "@demo/lib/contract";
export const message: Id = greeting;`,
      );
      const graph = await loadWorkspaceGraph(root);
      const copy = `COPY --parents ${contract} ./`;
      const run =
        "RUN cd packages/svc && cd /app && bun build --compile --aot --outfile=/out/svc packages/svc/src/index.ts";
      const check = async (...lines: string[]) => {
        const dockerfileText = [
          "FROM oven/bun:1.5.0 AS base",
          "WORKDIR /app",
          "FROM base AS manifests",
          "RUN bun workspace-manifests.ts /workspace /closure @demo/svc",
          "FROM base AS sibling",
          copy,
          "FROM base AS deps",
          "RUN bun install --filter @demo/svc",
          "FROM deps AS build",
          "COPY --parents packages/svc packages/lib/package.json packages/lib/src/index.ts ./",
          ...lines,
        ].join("\n");
        const report = await checkDockerfileWorkspaceCopies({
          dockerfilePath: "packages/svc/Dockerfile",
          dockerfileText,
          graph,
        });
        return report.violations;
      };
      const plain = run.replace("cd packages/svc && cd /app && ", "");
      const missing = expect.stringContaining(contract);
      expect(await check(plain)).toContainEqual(missing);
      expect(await check(run)).toContainEqual(missing);
      expect(await check(run, copy)).toContainEqual(missing);
      expect(await check(copy, run)).toEqual([]);
      expect(await check(run.replace(" --aot", ""))).toEqual([]);
    },
  );
});

describe("static Dockerfile workspace-copy guard (synthetic fixtures)", () => {
  test("fails loudly on a synthetic broken Dockerfile and handles multi-line quoted filters", async () => {
    const tempRoot = await mkdtemp(
      nodePath.join(tmpdir(), "dockerfile-closure-guard-"),
    );
    try {
      const put = await writeWorkspaces(tempRoot);
      await put(
        "packages/svc/src/index.ts",
        'import { greeting } from "@demo/lib";\nconsole.log(greeting);\n',
      );

      const brokenDockerfile = [
        "FROM oven/bun:1.5.0 AS base",
        "WORKDIR /app",
        "FROM base AS manifests",
        "RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \\",
        `  '@demo/svc' \\`,
        '  "@demo/lib"',
        "FROM base AS deps",
        "RUN bun install --frozen-lockfile --filter '@demo/svc'",
        "FROM deps AS build",
        "COPY --parents packages/svc ./",
        "RUN cd packages/svc && bun run build",
        "FROM base AS prod-deps",
        "RUN bun install --frozen-lockfile --production --filter '@demo/svc'",
        "FROM base AS runtime",
        "COPY --from=prod-deps /app/ /app/",
        "COPY --parents packages/svc ./",
        "WORKDIR /app/packages/svc",
        'CMD ["bun", "src/index.ts"]',
      ].join("\n");

      const stages = parseDockerfileStages(brokenDockerfile);
      expect(parseWorkspaceManifestFilters(stages)).toEqual([
        "@demo/svc",
        "@demo/lib",
      ]);

      const syntheticGraph = await loadWorkspaceGraph(tempRoot);
      const brokenReport = await checkDockerfileWorkspaceCopies({
        dockerfilePath: "packages/svc/Dockerfile",
        dockerfileText: brokenDockerfile,
        graph: syntheticGraph,
      });

      expect(brokenReport.violations).toEqual([
        'packages/svc/Dockerfile [stage build]: missing COPY for @demo/lib (packages/lib) imported by packages/svc/src/index.ts via "@demo/lib"',
        'packages/svc/Dockerfile [stage runtime]: missing COPY for @demo/lib (packages/lib) imported by packages/svc/src/index.ts via "@demo/lib"',
      ]);

      const fixedDockerfile = brokenDockerfile.replaceAll(
        "COPY --parents packages/svc ./",
        "COPY --parents packages/svc packages/lib ./",
      );
      const fixedReport = await checkDockerfileWorkspaceCopies({
        dockerfilePath: "packages/svc/Dockerfile",
        dockerfileText: fixedDockerfile,
        graph: syntheticGraph,
      });
      expect(fixedReport.violations).toEqual([]);

      // Importing a devDependencies-only workspace at runtime must also fail
      // loudly because prod-deps omits it from the production closure.
      await Bun.write(
        nodePath.join(tempRoot, "packages/svc/src/index.ts"),
        'import { greeting } from "@demo/lib";\nimport { devFlag } from "@demo/dev-only";\nconsole.log(greeting, devFlag);\n',
      );
      const devLeakGraph = await loadWorkspaceGraph(tempRoot);
      const devLeakDockerfile = fixedDockerfile.replaceAll(
        "COPY --parents packages/svc packages/lib ./",
        "COPY --parents packages/svc packages/lib packages/dev-only ./",
      );
      const devLeakReport = await checkDockerfileWorkspaceCopies({
        dockerfilePath: "packages/svc/Dockerfile",
        dockerfileText: devLeakDockerfile,
        graph: devLeakGraph,
      });
      expect(devLeakReport.violations).toEqual([
        'packages/svc/Dockerfile [stage runtime]: @demo/dev-only (packages/dev-only) imported by packages/svc/src/index.ts via "@demo/dev-only" is missing from production workspace closure',
      ]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("static ops-model catalog registration guard", () => {
  test("every active application and infrastructure image target is registered in catalog-document.json and services.json", () => {
    expect(
      checkImageCatalogRegistration({ targets: APPLICATION_IMAGE_TARGETS }),
    ).toEqual([]);
    expect(
      checkImageCatalogRegistration({ targets: INFRASTRUCTURE_IMAGE_TARGETS }),
    ).toEqual([]);

    const owners = publicationOwners();
    expect(owners.image("alert-dashboard")).toBe("ops-dashboard");
    expect(owners.image("media")).toBe("media");
    expect(owners.image("woodpecker-config-extension")).toBe("woodpecker");
    expect(owners.image("agents")).toBe("agents");
    expect(owners.image("artifacts")).toBe("artifacts");
    expect(owners.image("experiments")).toBe("experiments");
  });

  test("fails loudly when an active application image target is missing from catalog-document.json or services.json", () => {
    const coreWithoutAgents = {
      ...CATALOG_CORE,
      services: CATALOG_CORE.services.filter(
        (service) => service.id !== "agents",
      ),
    };
    expect(
      checkImageCatalogRegistration({
        targets: ["agents"],
        core: coreWithoutAgents,
      }),
    ).toEqual([
      'image target "agents" has no first-party image:agents owner in packages/ops-model/catalog-document.json',
    ]);

    const servicesWithoutArtifacts = {
      ...SERVICE_CATALOG,
      services: SERVICE_CATALOG.services.filter(
        (service) => service.id !== "artifacts",
      ),
    };
    expect(
      checkImageCatalogRegistration({
        targets: ["artifacts"],
        serviceCatalog: servicesWithoutArtifacts,
      }),
    ).toEqual([
      'image target "artifacts" (catalog service "artifacts") is missing from packages/ops-model/services.json',
    ]);
  });
});
