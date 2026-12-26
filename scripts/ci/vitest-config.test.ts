import { mkdir, mkdtemp, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { minimatch } from "minimatch";
import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import defaultVitestConfig from "../../vitest.config.ts";

const { createVitestConfig, replaceBunImportMetaDir } = defaultVitestConfig;

function propertyRunsInTier(tier: string): string {
  return createVitestConfig({
    repositoryRoot: "/app",
    workspaceRoot: "/app/packages/media",
    tier,
  }).test.env.FC_NUM_RUNS;
}

function timeLimits(ci: string | undefined) {
  const { test: options } = createVitestConfig({
    repositoryRoot: "/app",
    workspaceRoot: "/app/packages/media",
    ci,
  });
  return {
    test: "testTimeout" in options ? options.testTimeout : undefined,
    hook: "hookTimeout" in options ? options.hookTimeout : undefined,
  };
}

describe("vitest.config.ts", () => {
  let directory = "";

  afterEach(async () => {
    if (directory !== "") {
      await rm(directory, { recursive: true, force: true });
      directory = "";
    }
  });

  test("excludes nested .claude/worktrees/** and .codex/** checkouts while keeping primary checkout tests", () => {
    const config = createVitestConfig({ mode: "test", command: "serve" });
    expect(config.test.exclude).toEqual(
      expect.arrayContaining(["**/.claude/worktrees/**", "**/.codex/**"]),
    );

    const matchesExclude = (candidate: string): boolean =>
      config.test.exclude.some((pattern) =>
        minimatch(candidate, pattern, { dot: true }),
      );

    expect(
      matchesExclude(
        ".claude/worktrees/subagent-1/scripts/ci/publish-delivery.test.ts",
      ),
    ).toBe(true);
    expect(
      matchesExclude(".codex/worktrees/worker/scripts/ci/verify.test.ts"),
    ).toBe(true);
    expect(matchesExclude("scripts/ci/publish-delivery.test.ts")).toBe(false);
    expect(matchesExclude("packages/temporal/src/worker-config.test.ts")).toBe(
      false,
    );
  });

  test("runs 100 fast-check runs in the ci tier and 10,000 in the extended tier", () => {
    // This worker already carries the config's own FC_NUM_RUNS.
    vi.stubEnv("FC_NUM_RUNS", undefined);
    expect([propertyRunsInTier("ci"), propertyRunsInTier("extended")]).toEqual([
      "100",
      "10000",
    ]);
    vi.stubEnv("FC_NUM_RUNS", "7");
    expect(propertyRunsInTier("extended")).toBe("7");
    vi.unstubAllEnvs();
  });

  test("allows tests and hooks more time in CI only", () => {
    expect(timeLimits("woodpecker")).toEqual({ test: 15_000, hook: 30_000 });
    expect(timeLimits(undefined)).toEqual({ test: undefined, hook: undefined });
    expect(timeLimits("")).toEqual({ test: undefined, hook: undefined });
  });

  test("isolates cacheDir and fsModuleCachePath per workspace, tier, and runtime inside node_modules/.vitest-cache", () => {
    const repoRoot = "/app";
    const sharedCacheRoot = path.join(
      repoRoot,
      "node_modules",
      ".vitest-cache",
    );
    const baseOptions = {
      repositoryRoot: repoRoot,
      runtime: "bun-1.4.5",
      resolveVitestRealpath: () =>
        "/app/node_modules/.bun/vitest@5.0.5+441ecf710ce58215/node_modules/vitest/package.json",
      readDirMtime: () => "1700000000000",
    };

    const rootConfig = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app",
      tier: "ci",
    });
    const mediaExtended = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app/packages/media",
      tier: "extended",
    });
    const temporalExtended = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app/packages/temporal",
      tier: "extended",
    });
    const temporalCi = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app/packages/temporal",
      tier: "ci",
    });
    const temporalNodeWorkflows = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app/packages/temporal",
      tier: "extended",
      runtime: "node-24.22.3",
    });

    expect(temporalExtended.test.setupFiles).toEqual([
      "/app/packages/temporal/test-setup.ts",
    ]);
    expect(rootConfig.cacheDir).toContain("root-ci-");
    expect(temporalExtended.cacheDir).toContain("packages__temporal-extended-");

    const allPaths = [
      rootConfig.cacheDir,
      rootConfig.test.fsModuleCachePath,
      mediaExtended.cacheDir,
      mediaExtended.test.fsModuleCachePath,
      temporalExtended.cacheDir,
      temporalExtended.test.fsModuleCachePath,
      temporalCi.cacheDir,
      temporalCi.test.fsModuleCachePath,
      temporalNodeWorkflows.cacheDir,
      temporalNodeWorkflows.test.fsModuleCachePath,
    ];
    expect(new Set(allPaths).size).toBe(allPaths.length);
    for (const candidate of allPaths) {
      expect(candidate.startsWith(`${sharedCacheRoot}${path.sep}`)).toBe(true);
    }
  });

  test("invalidates cache paths when resolved vitest peer-hash symlink realpath changes", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "vitest-peer-hash-"));
    const oldPeerDir = path.join(
      directory,
      "node_modules",
      ".bun",
      "vitest@5.0.5+fdeda39a862ede84",
      "node_modules",
      "vitest",
    );
    const newPeerDir = path.join(
      directory,
      "node_modules",
      ".bun",
      "vitest@5.0.5+441ecf710ce58215",
      "node_modules",
      "vitest",
    );
    const workspaceRoot = path.join(directory, "packages", "temporal");
    const workspaceNodeModules = path.join(workspaceRoot, "node_modules");
    await mkdir(oldPeerDir, { recursive: true });
    await mkdir(newPeerDir, { recursive: true });
    await mkdir(workspaceNodeModules, { recursive: true });
    await Bun.write(
      path.join(oldPeerDir, "package.json"),
      '{"name":"vitest","version":"5.0.5"}\n',
    );
    await Bun.write(
      path.join(newPeerDir, "package.json"),
      '{"name":"vitest","version":"5.0.5"}\n',
    );

    const vitestLink = path.join(workspaceNodeModules, "vitest");
    await symlink(oldPeerDir, vitestLink);

    const beforeConfig = createVitestConfig({
      repositoryRoot: directory,
      workspaceRoot,
      readDirMtime: () => "1700000000000",
    });
    const repeatBeforeConfig = createVitestConfig({
      repositoryRoot: directory,
      workspaceRoot,
      readDirMtime: () => "1700000000000",
    });
    expect(repeatBeforeConfig.cacheDir).toBe(beforeConfig.cacheDir);
    expect(repeatBeforeConfig.test.fsModuleCachePath).toBe(
      beforeConfig.test.fsModuleCachePath,
    );

    await unlink(vitestLink);
    await symlink(newPeerDir, vitestLink);

    const afterConfig = createVitestConfig({
      repositoryRoot: directory,
      workspaceRoot,
      readDirMtime: () => "1700000000000",
    });
    expect(afterConfig.cacheDir).not.toBe(beforeConfig.cacheDir);
    expect(afterConfig.test.fsModuleCachePath).not.toBe(
      beforeConfig.test.fsModuleCachePath,
    );
  });
});

describe("vitest.config.ts default export and CI scratch root", () => {
  test("exports a plain config object as default so packages/the-storm/vitest.e2e.config.ts loads cleanly", async () => {
    expect(typeof defaultVitestConfig).toBe("object");
    expect(defaultVitestConfig).not.toBeNull();

    const stormConfigPath = path.join(
      import.meta.dirname,
      "..",
      "..",
      "packages",
      "the-storm",
      "vitest.e2e.config.ts",
    );
    const StormConfigModuleSchema = z.object({
      default: z.object({
        cacheDir: z.string(),
        test: z.object({
          include: z.array(z.string()),
          fsModuleCachePath: z.string(),
          fileParallelism: z.boolean(),
        }),
      }),
    });

    const stormModule: unknown = await import(stormConfigPath);
    const parsed = StormConfigModuleSchema.parse(stormModule);
    expect(parsed.default.test.include).toContain("tests/e2e/**/*.e2e.test.ts");
    expect(parsed.default.test.fileParallelism).toBe(false);
    expect(parsed.default.cacheDir.length).toBeGreaterThan(0);
    expect(parsed.default.test.fsModuleCachePath.length).toBeGreaterThan(0);
  });

  test("places isolated per-workspace caches under TMPDIR/vitest-cache when CI is set", () => {
    const ciScratchRoot = path.join("/dev/shm/ci-tmp", "vitest-cache");
    const baseOptions = {
      repositoryRoot: "/app",
      runtime: "bun-1.4.5",
      ci: "true",
      tempDir: "/dev/shm/ci-tmp",
      resolveVitestRealpath: () =>
        "/app/node_modules/.bun/vitest@5.0.5+441ecf710ce58215/node_modules/vitest/package.json",
      readDirMtime: () => "1700000000000",
    };

    const temporalCi = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app/packages/temporal",
      tier: "ci",
    });
    const mediaCi = createVitestConfig({
      ...baseOptions,
      workspaceRoot: "/app/packages/media",
      tier: "ci",
    });

    for (const candidate of [
      temporalCi.cacheDir,
      temporalCi.test.fsModuleCachePath,
      mediaCi.cacheDir,
      mediaCi.test.fsModuleCachePath,
    ]) {
      expect(candidate.startsWith(`${ciScratchRoot}${path.sep}`)).toBe(true);
      expect(candidate).not.toContain("node_modules/.vitest-cache");
    }
    expect(temporalCi.cacheDir).not.toBe(mediaCi.cacheDir);
  });
});

describe("replaceBunImportMetaDir", () => {
  const filename = "/repo/packages/demo/src/example.test.ts";
  const dirJson = JSON.stringify("/repo/packages/demo/src");
  const fileJson = JSON.stringify(filename);

  test("replaces import.meta.dir, import.meta.dirname, and import.meta.path across expression boundaries", () => {
    const input = [
      "const a = import.meta.dir;",
      "const b = import.meta.dirname;",
      "const c = import.meta.path;",
      "const d = path.join(import.meta.dir, import.meta.dirname, import.meta.path);",
      "const e = import.meta.dir.length + import.meta.path",
    ].join("\n");

    expect(replaceBunImportMetaDir(input, filename)).toBe(
      [
        `const a = ${dirJson};`,
        `const b = ${dirJson};`,
        `const c = ${fileJson};`,
        `const d = path.join(${dirJson}, ${dirJson}, ${fileJson});`,
        `const e = ${dirJson}.length + ${fileJson}`,
      ].join("\n"),
    );
  });

  test("replaces template interpolations including filenames with regex replacement tokens", () => {
    const dollarFile = "/repo/packages/$&demo/src/file.test.ts";
    const dollarDirJson = JSON.stringify("/repo/packages/$&demo/src");
    const dollarFileJson = JSON.stringify(dollarFile);
    // Split the literal so Vitest's own bun-import-meta transform does not
    // rewrite this test fixture before the test runs.
    const meta = "import.meta";
    const input = `const s = \`\${${meta}.dir}/\${${meta}.dirname}/\${${meta}.path}\`;`;

    expect(replaceBunImportMetaDir(input, dollarFile)).toBe(
      `const s = \`\${${dollarDirJson}}/\${${dollarDirJson}}/\${${dollarFileJson}}\`;`,
    );
  });

  test("does not match extended property names or unrelated import.meta properties", () => {
    const input = [
      "const a = import.meta.dirnameFoo;",
      "const b = import.meta.dir_name;",
      "const c = import.meta.dir2;",
      "const d = import.meta.pathName;",
      "const e = import.meta.path_1;",
      "const f = import.meta.url;",
    ].join("\n");

    expect(replaceBunImportMetaDir(input, filename)).toBe(input);
  });

  test("preserves strings, template literals, escapes, and comments without rewriting inside them", () => {
    const input = [
      "// import.meta.dir in line comment",
      "/* import.meta.dirname and import.meta.path in block comment */",
      "/*/ import.meta.dir still inside block comment */",
      String.raw`const s1 = "import.meta.dir \" import.meta.dirname";`,
      String.raw`const s2 = 'import.meta.path \' import.meta.dir';`,
      "const s3 = `import.meta.dir literal`;",
      String.raw`const afterEscapedSlash = "\\" + import.meta.dir;`,
      "const trailing = import.meta.path; // import.meta.dir at eof without newline",
    ].join("\n");

    expect(replaceBunImportMetaDir(input, filename)).toBe(
      [
        "// import.meta.dir in line comment",
        "/* import.meta.dirname and import.meta.path in block comment */",
        "/*/ import.meta.dir still inside block comment */",
        String.raw`const s1 = "import.meta.dir \" import.meta.dirname";`,
        String.raw`const s2 = 'import.meta.path \' import.meta.dir';`,
        "const s3 = `import.meta.dir literal`;",
        String.raw`const afterEscapedSlash = "\\" + ${dirJson};`,
        `const trailing = ${fileJson}; // import.meta.dir at eof without newline`,
      ].join("\n"),
    );
  });

  test("handles unclosed block comments and trailing backslash escapes at EOF", () => {
    const unclosedBlock = "const a = import.meta.dir; /* import.meta.path";
    expect(replaceBunImportMetaDir(unclosedBlock, filename)).toBe(
      `const a = ${dirJson}; /* import.meta.path`,
    );

    const trailingBackslash = 'const a = import.meta.dir; const b = "\\';
    expect(replaceBunImportMetaDir(trailingBackslash, filename)).toBe(
      `const a = ${dirJson}; const b = "\\`,
    );
  });

  test("transforms a 60 KB synthetic file in linear time while preserving comments and literals", () => {
    const filler =
      'const row = { label: "import.meta.dir", value: foo(1, 2) }; // import.meta.path\n';
    const body = filler.repeat(750);
    const input = `const head = import.meta.dir;\n${body}const tail = import.meta.path;\n`;
    expect(input.length).toBeGreaterThan(50_000);

    const started = performance.now();
    const transformed = replaceBunImportMetaDir(input, filename);
    const elapsedMs = performance.now() - started;

    expect(transformed).toBe(
      `const head = ${dirJson};\n${body}const tail = ${fileJson};\n`,
    );
    expect(elapsedMs).toBeLessThan(200);
  });

  test("bun-import-meta plugin strips query suffixes and skips virtual modules", () => {
    const config = createVitestConfig({ mode: "test", command: "serve" });
    const plugin = config.plugins.find(
      (entry) => entry.name === "bun-import-meta",
    );
    expect(plugin).toBeDefined();
    if (plugin === undefined || !("transform" in plugin)) {
      throw new Error("bun-import-meta plugin missing transform hook");
    }

    expect(plugin.transform("const x = import.meta.dir;", "\0virtual")).toBe(
      undefined,
    );
    expect(plugin.transform("const x = 1;", filename)).toBe(undefined);
    expect(
      plugin.transform("const x = import.meta.dir;", `${filename}?v=123`),
    ).toBe(`const x = ${dirJson};`);
  });
});
