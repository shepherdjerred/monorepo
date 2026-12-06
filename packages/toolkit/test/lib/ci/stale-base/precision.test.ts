import { afterEach, describe, expect, test, vi } from "vitest";
import { GitHubClient } from "#lib/ci/github.ts";
import {
  computeStaleBaseOverlap,
  evaluateStaleBase,
  type DiffFile,
} from "#lib/ci/stale-base/evaluate.ts";
import {
  compareBunLockClosures,
  parseBunLock,
} from "#lib/ci/stale-base/lockfile.ts";
import {
  buildWorkspaceGraph,
  isGlobalRootInput,
} from "#lib/ci/stale-base/workspaces.ts";

const HEAD_SHA = "1".repeat(40);
const BASE_SHA = "2".repeat(40);
const MAIN_SHA = "3".repeat(40);

function modified(filename: string): DiffFile {
  return { filename, status: "modified" };
}

function syntheticGraph() {
  return buildWorkspaceGraph("/repo", [
    {
      name: "@shepherdjerred/root-scripts",
      dir: "scripts",
      workspaceDependencies: [],
    },
    {
      name: "@shepherdjerred/eslint-config",
      dir: "packages/eslint-config",
      workspaceDependencies: [],
    },
    {
      name: "@shepherdjerred/temporal",
      dir: "packages/temporal",
      workspaceDependencies: ["@shepherdjerred/eslint-config"],
    },
    {
      name: "@shepherdjerred/alert-dashboard",
      dir: "packages/alert-dashboard",
      workspaceDependencies: [],
    },
    {
      name: "@shepherdjerred/media",
      dir: "packages/media",
      workspaceDependencies: [],
    },
  ]);
}

function makeLockfile(options: {
  eslintUnicornVersion?: string;
  alertLibVersion?: string;
  vitestVersion?: string;
  catalogReactVersion?: string;
  overrides?: Record<string, string>;
}): string {
  const unicorn = options.eslintUnicornVersion ?? "77.0.0";
  const alertLib = options.alertLibVersion ?? "1.0.0";
  const vitest = options.vitestVersion ?? "5.1.2";
  const react = options.catalogReactVersion ?? "19.3.1";
  return JSON.stringify(
    {
      lockfileVersion: 2,
      configVersion: 1,
      ...(options.overrides === undefined
        ? {}
        : { overrides: options.overrides }),
      catalog: {
        react,
      },
      workspaces: {
        "": {
          name: "@shepherdjerred/monorepo",
          devDependencies: {
            vitest,
          },
        },
        "packages/eslint-config": {
          name: "@shepherdjerred/eslint-config",
          dependencies: {
            "eslint-plugin-unicorn": `^${unicorn}`,
          },
        },
        "packages/temporal": {
          name: "@shepherdjerred/temporal",
          devDependencies: {
            "@shepherdjerred/eslint-config": "workspace:*",
          },
        },
        "packages/alert-dashboard": {
          name: "@shepherdjerred/alert-dashboard",
          dependencies: {
            react: "catalog:",
            "alert-only-lib": `^${alertLib}`,
          },
        },
        "packages/media": {
          name: "@shepherdjerred/media",
          dependencies: {},
        },
      },
      packages: {
        vitest: [`vitest@${vitest}`, "", {}, `sha512-vitest-${vitest}`],
        "eslint-plugin-unicorn": [
          `eslint-plugin-unicorn@${unicorn}`,
          "",
          {},
          `sha512-unicorn-${unicorn}`,
        ],
        react: [`react@${react}`, "", {}, `sha512-react-${react}`],
        "alert-only-lib": [
          `alert-only-lib@${alertLib}`,
          "",
          {},
          `sha512-alert-${alertLib}`,
        ],
      },
    },
    null,
    2,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("non-test ci/ and scripts/ global root input exclusion", () => {
  test("excludes test/spec JS/TS files and README.md under ci/ and scripts/ while keeping scripts and shell tests global", () => {
    expect(
      isGlobalRootInput("ci/scripts/selectors/select-image-targets.test.ts"),
    ).toBe(false);
    expect(isGlobalRootInput("scripts/checks/foo.spec.mts")).toBe(false);
    expect(isGlobalRootInput("ci/README.md")).toBe(false);
    expect(isGlobalRootInput("scripts/checks/README.md")).toBe(false);

    expect(isGlobalRootInput("ci/scripts/toolchain.sh")).toBe(true);
    expect(isGlobalRootInput("ci/scripts/apt-https.test.sh")).toBe(true);
    expect(isGlobalRootInput("scripts/verify.ts")).toBe(true);
    expect(isGlobalRootInput("patches/foo.patch")).toBe(true);
    expect(isGlobalRootInput("bun.lock")).toBe(false);
  });

  test("does not invalidate unrelated app PRs when main edits ci/ test or README files, but still catches ci/ PRs", () => {
    const graph = syntheticGraph();

    const appPr = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 2,
      prFiles: [modified("packages/media/src/index.ts")],
      mainFiles: [
        modified("ci/scripts/selectors/select-image-targets.test.ts"),
        modified("scripts/README.md"),
      ],
      graph,
    });
    expect(appPr.stale).toBe(false);
    expect(appPr.verdict).toBe("disjoint_clean");

    const ciPr = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 2,
      prFiles: [modified("ci/scripts/selectors/select-image-targets.ts")],
      mainFiles: [
        modified("ci/scripts/selectors/select-image-targets.test.ts"),
      ],
      graph,
    });
    expect(ciPr.stale).toBe(true);
    expect(ciPr.reasons.join("\n")).toContain("@shepherdjerred/root-scripts");
  });
});

describe("closure-aware bun.lock attribution", () => {
  test("parses JSONC comments and trailing commas in bun.lock", () => {
    const lock = parseBunLock(`{
      // trailing commas & comments
      "lockfileVersion": 2,
      "configVersion": 1,
      "workspaces": {
        "packages/media": { "name": "@shepherdjerred/media", "dependencies": {}, },
      },
      "packages": {},
    }`);
    expect(lock.workspaces.has("packages/media")).toBe(true);
  });

  test("marks unrelated bun.lock workspace or catalog changes disjoint_clean", () => {
    const graph = syntheticGraph();
    const baseLock = makeLockfile({});
    const headLock = makeLockfile({
      alertLibVersion: "2.0.0",
      catalogReactVersion: "19.4.0",
    });

    const report = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 1,
      prFiles: [modified("packages/temporal/src/worker.ts")],
      mainFiles: [modified("bun.lock")],
      graph,
      lockfile: { base: baseLock, head: headLock },
    });
    expect(report.stale).toBe(false);
    expect(report.verdict).toBe("disjoint_clean");
  });

  test("catches transitive workspace:* dependency bumps (skew-08) and root devDep bumps", () => {
    const graph = syntheticGraph();
    const baseLock = makeLockfile({});

    const transitiveBump = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 1,
      prFiles: [modified("packages/temporal/src/worker.ts")],
      mainFiles: [modified("bun.lock")],
      graph,
      lockfile: {
        base: baseLock,
        head: makeLockfile({ eslintUnicornVersion: "78.0.0" }),
      },
    });
    expect(transitiveBump.stale).toBe(true);
    expect(transitiveBump.reasons.join("\n")).toContain("packages/temporal");

    const rootBump = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 1,
      prFiles: [modified("packages/media/src/index.ts")],
      mainFiles: [modified("bun.lock")],
      graph,
      lockfile: {
        base: baseLock,
        head: makeLockfile({ vitestVersion: "5.2.0" }),
      },
    });
    expect(rootBump.stale).toBe(true);
    expect(rootBump.reasons.join("\n")).toContain("<root>");

    const overrideBump = compareBunLockClosures({
      baseText: baseLock,
      headText: makeLockfile({ overrides: { foo: "1.0.0" } }),
      workspaceDirs: ["packages/media"],
    });
    expect(overrideBump).toMatchObject({
      kind: "changed",
      sentinelChanged: true,
    });
  });

  test("treats non-Bun PRs touching zero Bun workspaces as disjoint when main edits bun.lock", () => {
    const graph = syntheticGraph();
    const report = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 1,
      prFiles: [modified(".agents/skills/monorepo-delivery/SKILL.md")],
      mainFiles: [modified("bun.lock")],
      graph,
    });
    expect(report.stale).toBe(false);
    expect(report.verdict).toBe("disjoint_clean");
  });

  test("fails closed when bun.lock is unreadable or unparseable", () => {
    const graph = syntheticGraph();
    const unreadable = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 1,
      prFiles: [modified("packages/media/src/index.ts")],
      mainFiles: [modified("bun.lock")],
      graph,
      lockfile: { base: null, head: makeLockfile({}) },
    });
    expect(unreadable.stale).toBe(true);
    expect(unreadable.reasons.join("\n")).toContain("failing closed");

    const corrupt = computeStaleBaseOverlap({
      headSha: HEAD_SHA,
      mergeBaseSha: BASE_SHA,
      mainHeadSha: MAIN_SHA,
      behindBy: 1,
      prFiles: [modified("packages/media/src/index.ts")],
      mainFiles: [modified("bun.lock")],
      graph,
      lockfile: { base: "{ invalid jsonc", head: makeLockfile({}) },
    });
    expect(corrupt.stale).toBe(true);
    expect(corrupt.reasons.join("\n")).toContain("failing closed");
  });

  test("evaluateStaleBase fetches bun.lock at mergeBaseSha and mainHeadSha for Bun PRs", async () => {
    const graph = syntheticGraph();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: URL) => {
        const url = new URL(input);
        if (url.pathname.includes("/compare/")) {
          return Response.json({
            status: "diverged",
            ahead_by: 1,
            behind_by: 1,
            total_commits: 1,
            base_commit: { sha: HEAD_SHA },
            merge_base_commit: { sha: BASE_SHA },
            commits: [{ sha: MAIN_SHA }],
            files: [modified("bun.lock")],
          });
        }
        if (url.pathname.endsWith("/pulls/42/files")) {
          return Response.json([modified("packages/media/src/index.ts")]);
        }
        throw new Error(`Unexpected request: ${url.pathname}`);
      }),
    );

    const readFileAtRef = vi.fn(async (sha: string, filePath: string) => {
      expect(filePath).toBe("bun.lock");
      return sha === BASE_SHA
        ? makeLockfile({})
        : makeLockfile({ alertLibVersion: "2.0.0" });
    });

    const report = await evaluateStaleBase({
      github: new GitHubClient("test-token"),
      prNumber: 42,
      headSha: HEAD_SHA,
      graph,
      readFileAtRef,
    });
    expect(report.stale).toBe(false);
    expect(report.verdict).toBe("disjoint_clean");
    expect(readFileAtRef).toHaveBeenCalledTimes(2);
  });
});
