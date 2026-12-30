import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  TOOLKIT_BUILD_INPUT_PATHS,
  computeInputTreeDigest,
  type GitSyncRunner,
  type ToolkitBuildStamp,
} from "#lib/version/build-stamp.ts";
import {
  formatToolkitVersion,
  toolkitVersionOutput,
  warnIfInstalledBinaryStale,
} from "#lib/version/staleness.ts";

const BASE_TREE = [
  "100644 blob 1111111111111111111111111111111111111111\tpackages/code-review/src/index.ts",
  "100644 blob 2222222222222222222222222222222222222222\tpackages/toolkit/src/index.ts",
  "100644 blob 3333333333333333333333333333333333333333\tpackages/toolkit/src/index.test.ts",
].join("\n");

const TEST_ONLY_UPDATED_TREE = [
  "100644 blob 1111111111111111111111111111111111111111\tpackages/code-review/src/index.ts",
  "100644 blob 2222222222222222222222222222222222222222\tpackages/toolkit/src/index.ts",
  "100644 blob 4444444444444444444444444444444444444444\tpackages/toolkit/src/index.test.ts",
].join("\n");

const UPDATED_TREE = [
  "100644 blob 1111111111111111111111111111111111111111\tpackages/code-review/src/index.ts",
  "100644 blob 9999999999999999999999999999999999999999\tpackages/toolkit/src/index.ts",
].join("\n");

const STAMP: ToolkitBuildStamp = {
  commit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  inputDigest: computeInputTreeDigest(BASE_TREE),
  builtAt: "2026-11-08T23:19:00.000Z",
};

test("Toolkit JSON version exposes the exact build stamp without changing text output", () => {
  expect(JSON.parse(toolkitVersionOutput("0.1.0", "--json", STAMP))).toEqual({
    version: "0.1.0",
    ...STAMP,
  });
  expect(toolkitVersionOutput("0.1.0", undefined, STAMP)).toBe(
    formatToolkitVersion("0.1.0", STAMP),
  );
});

type FakeGitConfig = {
  readonly repoRoot?: string | null;
  readonly originMainSha?: string;
  readonly headSha?: string;
  readonly ancestors?: ReadonlySet<string>;
  readonly trees?: Readonly<Record<string, string>>;
};

function nonEmptyOut(value: string | undefined): {
  readonly exitCode: number;
  readonly stdout: string;
} {
  return value !== undefined && value.length > 0
    ? { exitCode: 0, stdout: `${value}\n` }
    : { exitCode: 1, stdout: "" };
}

function makeFakeGit(config: FakeGitConfig): GitSyncRunner {
  return (args) => {
    const sub = `${args[0] ?? ""}:${args[1] ?? ""}`;
    if (sub === "rev-parse:--show-toplevel") {
      return config.repoRoot === null
        ? { exitCode: 128, stdout: "" }
        : { exitCode: 0, stdout: `${config.repoRoot ?? "/monorepo"}\n` };
    }
    if (sub === "rev-parse:--verify") {
      const target = args[3] ?? "";
      return nonEmptyOut(
        target.startsWith("origin/main")
          ? config.originMainSha
          : config.headSha,
      );
    }
    if (sub === "merge-base:--is-ancestor") {
      const key = `${args[2] ?? ""}->${args[3] ?? ""}`;
      return { exitCode: config.ancestors?.has(key) ? 0 : 1, stdout: "" };
    }
    if (args[0] === "ls-tree") {
      const ref = args[1] === "-r" ? args[2] : args[1];
      return nonEmptyOut(config.trees?.[ref ?? ""]);
    }
    return { exitCode: 1, stdout: "" };
  };
}

describe("formatToolkitVersion", () => {
  test("formats uncompiled and compiled versions accurately", () => {
    expect(formatToolkitVersion("0.1.0", null)).toBe("toolkit 0.1.0");
    expect(formatToolkitVersion("0.1.0", STAMP)).toBe(
      "toolkit 0.1.0 (a1b2c3d, built 2026-11-08T23:19:00.000Z)",
    );
    expect(TOOLKIT_BUILD_INPUT_PATHS).toContain("packages/browser/src/client");
    expect(TOOLKIT_BUILD_INPUT_PATHS).toContain(
      "packages/browser/src/contract",
    );
    expect(TOOLKIT_BUILD_INPUT_PATHS).toContain("packages/delivery/src/shared");
    expect(TOOLKIT_BUILD_INPUT_PATHS).toContain("packages/tracker/src/shared");
    expect(TOOLKIT_BUILD_INPUT_PATHS).not.toContain("packages/browser");
    expect(TOOLKIT_BUILD_INPUT_PATHS).not.toContain("packages/delivery");
    expect(TOOLKIT_BUILD_INPUT_PATHS).not.toContain("packages/tracker");
  });
});

describe("warnIfInstalledBinaryStale", () => {
  test("launch helpers never probe Git, while interactive commands still do", () => {
    const probes: string[] = [];
    const runGit: GitSyncRunner = (args) => {
      probes.push(args.join(" "));
      return { exitCode: 1, stdout: "" };
    };
    for (const args of [
      ["agent", "identity-hook", "codex", "--local-only"],
      ["agent", "identity-hook", "claude-code", "--local-only"],
      ["agent", "resume-report", "--pid", "101"],
      ["llm", "proxy", "env", "codex", "--format", "json"],
    ]) {
      warnIfInstalledBinaryStale({}, { args, stamp: STAMP, runGit });
    }
    expect(probes).toEqual([]);
    for (const args of [
      ["agent", "list"],
      ["llm", "proxy", "status"],
    ]) {
      warnIfInstalledBinaryStale({}, { args, stamp: STAMP, runGit });
    }
    expect(probes).toEqual([
      "rev-parse --show-toplevel",
      "rev-parse --show-toplevel",
    ]);
  });

  test("is a no-op when uncompiled, when TOOLKIT_NO_STALE_WARNING=1, or outside the monorepo", () => {
    const warnings: string[] = [];
    warnIfInstalledBinaryStale(
      {},
      { stamp: null, writeWarning: (line) => warnings.push(line) },
    );
    warnIfInstalledBinaryStale(
      { TOOLKIT_NO_STALE_WARNING: "1" },
      {
        stamp: STAMP,
        isMonorepoRoot: () => true,
        runGit: makeFakeGit({
          originMainSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          ancestors: new Set([`${STAMP.commit}->origin/main`]),
          trees: { "origin/main": UPDATED_TREE },
        }),
        writeWarning: (line) => warnings.push(line),
      },
    );
    warnIfInstalledBinaryStale(
      {},
      {
        stamp: STAMP,
        isMonorepoRoot: () => false,
        runGit: makeFakeGit({ repoRoot: "/other-repo" }),
        writeWarning: (line) => warnings.push(line),
      },
    );
    expect(warnings).toEqual([]);
  });

  test("stays silent when origin/main moved only in unrelated packages or when build is ahead of main", () => {
    const warnings: string[] = [];
    warnIfInstalledBinaryStale(
      {},
      {
        stamp: STAMP,
        isMonorepoRoot: () => true,
        runGit: makeFakeGit({
          originMainSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          ancestors: new Set([
            `${STAMP.commit}->origin/main`,
            `${STAMP.commit}->HEAD`,
          ]),
          trees: { "origin/main": BASE_TREE, HEAD: BASE_TREE },
        }),
        writeWarning: (line) => warnings.push(line),
      },
    );
    warnIfInstalledBinaryStale(
      {},
      {
        stamp: STAMP,
        isMonorepoRoot: () => true,
        runGit: makeFakeGit({
          originMainSha: "cccccccccccccccccccccccccccccccccccccccc",
          headSha: "cccccccccccccccccccccccccccccccccccccccc",
          ancestors: new Set(),
          trees: { "origin/main": UPDATED_TREE, HEAD: UPDATED_TREE },
        }),
        writeWarning: (line) => warnings.push(line),
      },
    );
    warnIfInstalledBinaryStale(
      {},
      {
        stamp: STAMP,
        isMonorepoRoot: () => true,
        runGit: makeFakeGit({
          originMainSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          headSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          ancestors: new Set([
            `${STAMP.commit}->origin/main`,
            `${STAMP.commit}->HEAD`,
          ]),
          trees: {
            "origin/main": TEST_ONLY_UPDATED_TREE,
            HEAD: TEST_ONLY_UPDATED_TREE,
          },
        }),
        writeWarning: (line) => warnings.push(line),
      },
    );
    expect(warnings).toEqual([]);
  });

  test("warns once when lagging origin/main or HEAD with changed toolkit input trees", () => {
    const mainWarnings: string[] = [];
    warnIfInstalledBinaryStale(
      {},
      {
        stamp: STAMP,
        isMonorepoRoot: () => true,
        runGit: makeFakeGit({
          originMainSha: "dddddddddddddddddddddddddddddddddddddddd",
          headSha: "dddddddddddddddddddddddddddddddddddddddd",
          ancestors: new Set([
            `${STAMP.commit}->origin/main`,
            `${STAMP.commit}->HEAD`,
          ]),
          trees: { "origin/main": UPDATED_TREE, HEAD: UPDATED_TREE },
        }),
        writeWarning: (line) => mainWarnings.push(line),
      },
    );
    expect(mainWarnings).toEqual([
      "toolkit: warning: installed binary (a1b2c3d, built 2026-11-08) lags origin/main; run 'bun run --cwd packages/toolkit install:local'",
    ]);

    const headWarnings: string[] = [];
    warnIfInstalledBinaryStale(
      {},
      {
        stamp: STAMP,
        isMonorepoRoot: () => true,
        runGit: makeFakeGit({
          originMainSha: STAMP.commit,
          headSha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
          ancestors: new Set([`${STAMP.commit}->HEAD`]),
          trees: { "origin/main": BASE_TREE, HEAD: UPDATED_TREE },
        }),
        writeWarning: (line) => headWarnings.push(line),
      },
    );
    expect(headWarnings).toEqual([
      "toolkit: warning: installed binary (a1b2c3d, built 2026-11-08) lags HEAD; run 'bun run --cwd packages/toolkit install:local'",
    ]);
  });

  test("checks packages/toolkit/package.json via the filesystem without spawning POSIX test", async () => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "toolkit-staleness-"));
    try {
      const staleGit = makeFakeGit({
        repoRoot: tmpRoot,
        originMainSha: "ffffffffffffffffffffffffffffffffffffffff",
        ancestors: new Set([`${STAMP.commit}->origin/main`]),
        trees: { "origin/main": UPDATED_TREE },
      });

      const missingWarnings: string[] = [];
      warnIfInstalledBinaryStale(
        {},
        {
          stamp: STAMP,
          runGit: staleGit,
          writeWarning: (line) => missingWarnings.push(line),
        },
      );
      expect(missingWarnings).toEqual([]);

      await mkdir(path.join(tmpRoot, "packages", "toolkit"), {
        recursive: true,
      });
      await writeFile(
        path.join(tmpRoot, "packages", "toolkit", "package.json"),
        "{}",
      );

      const presentWarnings: string[] = [];
      warnIfInstalledBinaryStale(
        {},
        {
          stamp: STAMP,
          runGit: staleGit,
          writeWarning: (line) => presentWarnings.push(line),
        },
      );
      expect(presentWarnings).toEqual([
        "toolkit: warning: installed binary (a1b2c3d, built 2026-11-08) lags origin/main; run 'bun run --cwd packages/toolkit install:local'",
      ]);
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  });
});
