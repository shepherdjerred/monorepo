import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { CATALOG_CORE } from "../../../../packages/ops-model/src/delivery-catalog/core.ts";
import { SERVICE_CATALOG } from "../../../../packages/ops-model/src/catalog.ts";
import { publicationOwners } from "../../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import { renderBakeConfig } from "../bake/config.ts";
import {
  parseDockerfileStages,
  parseWorkspaceManifestFilters,
} from "./dockerfile-stage-entrypoints.ts";
import {
  checkDockerfileWorkspaceCopies,
  checkImageCatalogRegistration,
  type DockerfileClosureReport,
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

function collectApplicationAndUpstreamDockerfiles(): {
  readonly target: string;
  readonly dockerfile: string;
}[] {
  const bake = renderBakeConfig();
  const names = new Set<string>(APPLICATION_IMAGE_TARGETS);
  for (const target of APPLICATION_IMAGE_TARGETS) {
    for (const value of Object.values(bake.target[target]?.contexts ?? {})) {
      if (value.startsWith("target:")) {
        names.add(value.slice("target:".length));
      }
    }
  }
  const results: { target: string; dockerfile: string }[] = [];
  for (const name of [...names].sort()) {
    const body = bake.target[name];
    if (body === undefined) continue;
    const parent = body.inherits?.[0];
    const inherited = parent === undefined ? undefined : bake.target[parent];
    const context = body.context ?? inherited?.context ?? ".";
    const dockerfile = nodePath.join(context, body.dockerfile ?? "Dockerfile");
    results.push({ target: name, dockerfile });
  }
  return results;
}

const repoGraphPromise: Promise<WorkspaceGraph> = loadWorkspaceGraph(REPO_ROOT);

describe("static Dockerfile workspace-copy guard (live Dockerfiles)", () => {
  test(
    "every application and upstream Dockerfile copies all build and runtime workspace imports",
    async () => {
      const graph = await repoGraphPromise;
      const targets = collectApplicationAndUpstreamDockerfiles();
      const reports = new Map<string, DockerfileClosureReport>();
      const allViolations: string[] = [];

      const evaluated = await Promise.all(
        targets.map(async ({ target, dockerfile }) => {
          const dockerfileText = await Bun.file(
            nodePath.join(REPO_ROOT, dockerfile),
          ).text();
          const report = await checkDockerfileWorkspaceCopies({
            dockerfilePath: dockerfile,
            dockerfileText,
            graph,
          });
          return { target, report };
        }),
      );
      for (const { target, report } of evaluated) {
        if (!report.usesWorkspaceManifests) continue;
        reports.set(target, report);
        allViolations.push(...report.violations);
      }

      expect(reports.size).toBeGreaterThanOrEqual(25);
      expect(allViolations).toEqual([]);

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
      expect(reports.get("flags")?.runtimeCheck?.reachableWorkspaces).toContain(
        "@shepherdjerred/console-server",
      );
      expect(
        reports.get("errors")?.runtimeCheck?.reachableWorkspaces,
      ).toContain("@shepherdjerred/ops-model");
      expect(
        reports.get("temporal-worker")?.runtimeCheck?.reachableWorkspaces,
      ).toContain("@shepherdjerred/incidents");
    },
    GUARD_TIMEOUT_MS,
  );

  test.each([
    {
      name: "INC-4 storm-stats missing packages/loaded in build",
      dockerfile: "packages/storm-stats/Dockerfile",
      removedPath: "packages/loaded",
      expectedStage: "build",
    },
    {
      name: "INC-14 charts missing packages/console-client in client-build",
      dockerfile: "packages/charts/Dockerfile",
      removedPath: "packages/console-client",
      expectedStage: "client-build",
    },
    {
      name: "INC-21 flags missing packages/console-server in runtime",
      dockerfile: "packages/flags/Dockerfile",
      removedPath: "packages/console-server",
      expectedStage: "runtime",
    },
    {
      name: "Nov 28 errors missing packages/ops-model in runtime",
      dockerfile: "packages/errors/Dockerfile",
      removedPath: "packages/ops-model",
      expectedStage: "runtime",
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

describe("static Dockerfile workspace-copy guard (synthetic fixtures)", () => {
  test("fails loudly on a synthetic broken Dockerfile and handles multi-line quoted filters", async () => {
    const tempRoot = await mkdtemp(
      nodePath.join(tmpdir(), "dockerfile-closure-guard-"),
    );
    try {
      await mkdir(nodePath.join(tempRoot, "packages/svc/src"), {
        recursive: true,
      });
      await mkdir(nodePath.join(tempRoot, "packages/lib/src"), {
        recursive: true,
      });
      await mkdir(nodePath.join(tempRoot, "packages/dev-only/src"), {
        recursive: true,
      });

      await Bun.write(
        nodePath.join(tempRoot, "package.json"),
        JSON.stringify({
          name: "synthetic-monorepo",
          private: true,
          workspaces: ["packages/svc", "packages/lib", "packages/dev-only"],
        }),
      );
      await Bun.write(
        nodePath.join(tempRoot, "packages/lib/package.json"),
        JSON.stringify({
          name: "@demo/lib",
          exports: { ".": "./src/index.ts" },
        }),
      );
      await Bun.write(
        nodePath.join(tempRoot, "packages/lib/src/index.ts"),
        "export const greeting = 'hello';\n",
      );
      await Bun.write(
        nodePath.join(tempRoot, "packages/dev-only/package.json"),
        JSON.stringify({
          name: "@demo/dev-only",
          exports: { ".": "./src/index.ts" },
        }),
      );
      await Bun.write(
        nodePath.join(tempRoot, "packages/dev-only/src/index.ts"),
        "export const devFlag = true;\n",
      );
      await Bun.write(
        nodePath.join(tempRoot, "packages/svc/package.json"),
        JSON.stringify({
          name: "@demo/svc",
          scripts: { build: "bun build src/index.ts --outdir dist" },
          dependencies: { "@demo/lib": "workspace:*" },
          devDependencies: { "@demo/dev-only": "workspace:*" },
        }),
      );
      await Bun.write(
        nodePath.join(tempRoot, "packages/svc/src/index.ts"),
        'import { greeting } from "@demo/lib";\nconsole.log(greeting);\n',
      );

      const brokenDockerfile = [
        "FROM oven/bun:1.4.5 AS base",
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
    expect(owners.image("media")).toBe("streambot");
    expect(owners.image("woodpecker-config-extension")).toBe("woodpecker");
    expect(owners.image("brim-service")).toBe("brim-service");
    expect(owners.image("artifacts")).toBe("artifacts");
    expect(owners.image("experiments")).toBe("experiments");
  });

  test("fails loudly when an active application image target is missing from catalog-document.json or services.json", () => {
    const coreWithoutBrim = {
      ...CATALOG_CORE,
      services: CATALOG_CORE.services.filter(
        (service) => service.id !== "brim-service",
      ),
    };
    expect(
      checkImageCatalogRegistration({
        targets: ["brim-service"],
        core: coreWithoutBrim,
      }),
    ).toEqual([
      'image target "brim-service" has no first-party image:brim-service owner in packages/ops-model/catalog-document.json',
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
