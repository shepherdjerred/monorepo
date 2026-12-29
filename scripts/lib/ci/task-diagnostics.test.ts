import {
  chmod,
  cp,
  mkdtemp,
  mkdir,
  rm,
  symlink,
  truncate,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  collectTaskDiagnostics,
  TaskDiagnosticsSchema,
  TURBO_SUMMARY_MAX_BYTES,
  TurboDiagnosticSchema,
  sanitizeTurboInputs,
} from "./task-diagnostics.ts";
import {
  prepareDiagnostics,
  readDiagnosticInput,
  retainDiagnostics,
} from "../../ci/run-with-diagnostics.ts";

const directories: string[] = [];
test("Turbo null environment declarations mean no declared variable names", () => {
  const raw = summary();
  const task = raw.tasks[0];
  if (task === undefined) throw new Error("Missing fixture task");
  const safe = sanitizeTurboInputs({
    ...raw,
    tasks: [
      {
        ...task,
        resolvedTaskDefinition: { env: null, passThroughEnv: null },
      },
    ],
  });
  expect(safe.tasks[0]?.environmentVariableNames).toEqual([]);
  expect(JSON.stringify(safe)).not.toContain("sentinel");
  expect(() =>
    sanitizeTurboInputs({
      ...raw,
      tasks: [{ ...task, resolvedTaskDefinition: { passThroughEnv: 1 } }],
    }),
  ).toThrow();
});
test("input auditing keeps file hashes and variable names while removing secret-bearing fields", () => {
  const raw = summary();
  const task = raw.tasks[0];
  if (task === undefined) throw new Error("Missing fixture task");
  const safe = sanitizeTurboInputs({
    ...raw,
    tasks: [
      {
        ...task,
        inputs: {
          "source with spaces.ts": "abc123",
          ".env.prod": "abc123",
          "secrets/token": "def456",
        },
        resolvedTaskDefinition: {
          env: ["NODE_ENV", "TOKEN=sentinel-value"],
          passThroughEnv: ["PATH"],
        },
        environmentVariables: { TOKEN: "sentinel-value" },
      },
    ],
  });
  expect(safe.tasks[0]?.inputHashes).toEqual({
    "source with spaces.ts": "abc123",
  });
  expect(safe.tasks[0]?.environmentVariableNames).toEqual(["NODE_ENV", "PATH"]);
  expect(JSON.stringify(safe)).not.toContain("sentinel");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(
    directories
      .splice(0)
      .map(async (directory) =>
        rm(directory, { recursive: true, force: true }),
      ),
  );
});

async function repository(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ci-diagnostic-test-"));
  directories.push(directory);
  await mkdir(path.join(directory, ".turbo/runs"), { recursive: true });
  await mkdir(path.join(directory, ".git"));
  return directory;
}

const identity = {
  version: 1 as const,
  pipeline: "123",
  commit: "a".repeat(40),
  workflow: "verify" as const,
  startedAt: 100,
  finishedAt: 500,
  exitCode: 0,
};

function summary() {
  return {
    id: "run-one",
    turboVersion: "2.11.7",
    environmentVariables: { secret: "sentinel-secret" },
    execution: {
      startTime: 200,
      endTime: 400,
      exitCode: 0,
      success: 1,
      failed: 0,
      cached: 1,
      attempted: 1,
      command: "sentinel-command",
    },
    tasks: [
      {
        taskId: "@test/package#test:ci",
        hash: "abcd1234",
        cache: { local: false, remote: true, status: "HIT", timeSaved: 25 },
        execution: { startTime: 210, endTime: 390, exitCode: 0 },
        dependencies: ["@test/package#build"],
        command: "sentinel-task-command",
        environmentVariables: { secret: "sentinel-secret" },
        inputs: { ".env": "sentinel-input" },
        resolvedTaskDefinition: { env: ["sentinel-env"] },
      },
    ],
  };
}

test("retains only allowlisted task, cache and timing evidence", () => {
  const sanitized = TurboDiagnosticSchema.parse(summary());
  expect(sanitized.tasks[0]).toEqual({
    taskId: "@test/package#test:ci",
    hash: "abcd1234",
    cache: { local: false, remote: true, status: "HIT", timeSaved: 25 },
    dependencies: ["@test/package#build"],
    execution: { startTime: 210, endTime: 390, exitCode: 0 },
  });
  expect(JSON.stringify(sanitized)).not.toContain("sentinel");
});

test("collects new summaries, excludes earlier runs, and binds identity", async () => {
  const root = await repository();
  await Bun.write(
    path.join(root, ".turbo/runs/old.json"),
    "invalid old summary",
  );
  await Bun.write(
    path.join(root, ".turbo/runs/new.json"),
    JSON.stringify(summary()),
  );
  const report = await collectTaskDiagnostics(
    identity,
    new Set(["old.json"]),
    root,
  );
  expect(report).toMatchObject({ ...identity, collectionFailed: false });
  expect(report.turbo).toHaveLength(1);
});

test("validates retained paths in both scopes and strips private inputs before validation", async () => {
  const root = await repository();
  const raw = summary();
  const inputs = {
    "packages/🛠️/naïve file.ts": "abcd1234",
    "packages/.env.production": "sentinel",
    "scripts/Credentials/local": "sentinel",
    "Secrets.json": "sentinel",
  };
  await Bun.write(
    path.join(root, ".turbo/runs/run.json"),
    JSON.stringify({
      ...raw,
      globalCacheInputs: { files: inputs },
      tasks: raw.tasks.map((task) => ({ ...task, inputs })),
    }),
  );
  const report = await collectTaskDiagnostics(identity, new Set(), root);
  const expected = { "packages/🛠️/naïve file.ts": "abcd1234" };
  expect(report.turbo[0]?.globalInputHashes).toEqual(expected);
  expect(report.turbo[0]?.tasks[0]?.inputHashes).toEqual(expected);
  expect(JSON.stringify(report)).not.toContain("sentinel");
  expect(TaskDiagnosticsSchema.parse(report)).toEqual(report);
});

test.each([
  "",
  "a\u0000b",
  "abc\u{1F}",
  "🛠️\u{7F}",
  "/absolute",
  "a".repeat(2049),
])("rejects invalid input paths in both scopes (case %#)", async (name) => {
  const root = await repository();
  const raw = summary();
  const inputs = { [name]: "ab12" };
  for (const data of [
    { ...raw, globalCacheInputs: { files: inputs } },
    { ...raw, tasks: raw.tasks.map((task) => ({ ...task, inputs })) },
  ]) {
    await Bun.write(
      path.join(root, ".turbo/runs/run.json"),
      JSON.stringify(data),
    );
    await expect(
      collectTaskDiagnostics(identity, new Set(), root),
    ).rejects.toThrow();
  }
});

test("collects Turbo summaries with an unset pass-through environment", async () => {
  const root = await repository();
  const raw = summary();
  const task = raw.tasks[0];
  if (task === undefined) throw new Error("Missing fixture task");
  await Bun.write(
    path.join(root, ".turbo/runs/nullable-environment.json"),
    JSON.stringify({
      ...raw,
      tasks: [
        {
          ...task,
          // Turbo 2.11.7 emits null when passThroughEnv is unset.
          resolvedTaskDefinition: { env: ["NODE_ENV"], passThroughEnv: null },
        },
      ],
    }),
  );
  const report = await collectTaskDiagnostics(identity, new Set(), root);
  expect(report.collectionFailed).toBe(false);
  expect(report.turbo[0]?.tasks[0]?.environmentVariableNames).toEqual([
    "NODE_ENV",
  ]);
  expect(JSON.stringify(report)).not.toContain("sentinel");
});

test("accepts large repository summaries while stripping their input payload", async () => {
  const root = await repository();
  await Bun.write(
    path.join(root, ".turbo/runs/large.json"),
    JSON.stringify({
      ...summary(),
      ignoredInputs: "x".repeat(21 * 1024 * 1024),
    }),
  );
  const report = await collectTaskDiagnostics(identity, new Set(), root);
  expect(report.collectionFailed).toBe(false);
  expect(report.turbo).toHaveLength(1);
  expect(JSON.stringify(report)).not.toContain("ignoredInputs");
  expect(JSON.stringify(report).length).toBeLessThan(2000);
});

test("rejects oversized summaries before parsing or allocating their payload", async () => {
  const root = await repository();
  const file = path.join(root, ".turbo/runs/oversized.json");
  await Bun.write(file, "{}");
  await truncate(file, TURBO_SUMMARY_MAX_BYTES + 1);
  await expect(
    collectTaskDiagnostics(identity, new Set(), root),
  ).rejects.toThrow("Diagnostic input exceeds its size limit");
});

test("browser selection strips exception text, paths and arbitrary metadata", async () => {
  const root = await repository();
  await Bun.write(
    path.join(root, "playwright-selection-report.json"),
    JSON.stringify({
      base: null,
      mode: "all",
      globalReason: "sentinel-exception",
      changedPaths: ["sentinel-path"],
      targets: [
        {
          package: "@test/browser",
          cache: "NOT_RUN",
          reasons: ["sentinel-reason"],
        },
      ],
    }),
  );
  const report = await collectTaskDiagnostics(
    { ...identity, workflow: "playwright-e2e", exitCode: 1 },
    new Set(),
    root,
  );
  expect(report.browserSelection).toEqual({
    base: null,
    mode: "all",
    targets: [{ package: "@test/browser", cache: "NOT_RUN" }],
  });
  expect(JSON.stringify(report)).not.toContain("sentinel");
});

test.each([
  "playwright-e2e",
  "playwright-apps-e2e",
  "playwright-media-e2e",
] as const)(
  "%s removes stale browser selection and accepts fresh reports on coarse clocks",
  async (workflow) => {
    const root = await repository();
    const selection = path.join(root, "playwright-selection-report.json");
    await Bun.write(selection, "old report");
    await prepareDiagnostics(workflow, root);
    expect(await Bun.file(selection).exists()).toBe(false);
    const record = { base: null, mode: "selected", targets: [] };
    await Bun.write(selection, JSON.stringify(record));
    await utimes(selection, new Date(0), new Date(0));
    const report = await collectTaskDiagnostics(
      { ...identity, workflow },
      new Set(),
      root,
    );
    expect(report.browserSelection).toEqual(record);
  },
);

test.each([0, 42])(
  "publishes even when the task exits %i",
  async (exitCode) => {
    vi.stubEnv("RUSTC_WRAPPER", "");
    const root = await repository();
    const upload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    expect(
      await retainDiagnostics(
        { ...identity, exitCode },
        new Set(),
        root,
        upload,
      ),
    ).toBe(exitCode);
    expect(upload).toHaveBeenCalledWith({
      ...identity,
      exitCode,
      collectionFailed: false,
      turbo: [],
      testTimings: noSuites,
    });
  },
);

const noSuites = { version: 1 as const, suites: [] };
const junitReport = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="1" failures="1" time="12.25">
  <testsuite name="@test/package::src/slow.integration.test.ts" tests="1" failures="1" errors="0" skipped="0" time="12.25">
    <testcase classname="@test/package::src/slow.integration.test.ts" name="boots" time="12.25">
      <failure message="sentinel-failure">TOKEN=sentinel-secret</failure>
      <system-out>sentinel-output</system-out>
    </testcase>
  </testsuite>
</testsuites>
`;
const junitSuite = {
  report: "test__package/vitest.xml",
  name: "@test/package::src/slow.integration.test.ts",
  seconds: 12.25,
  tests: 1,
  failures: 1,
};

test("the schema carries optional per-suite timings and rejects malformed ones", () => {
  const base = { ...identity, collectionFailed: false, turbo: [] };
  expect(TaskDiagnosticsSchema.parse(base).testTimings).toBeUndefined();
  expect(
    TaskDiagnosticsSchema.parse({
      ...base,
      testTimings: { version: 1, suites: [junitSuite] },
    }).testTimings,
  ).toEqual({ version: 1, suites: [junitSuite] });
  for (const testTimings of [
    { version: 1, suites: Array.from({ length: 20_001 }, () => junitSuite) },
    { version: 1, suites: [{ ...junitSuite, name: "x".repeat(301) }] },
    { version: 1, suites: [{ ...junitSuite, seconds: -1 }] },
    { version: 1, suites: [{ ...junitSuite, report: "../escape.xml" }] },
    { version: 2, suites: [] },
  ]) {
    expect(
      TaskDiagnosticsSchema.safeParse({ ...base, testTimings }).success,
    ).toBe(false);
  }
});

test("attaches suite timings from JUnit reports without their test-case bodies", async () => {
  const root = await repository();
  const report = path.join(root, ".ci-reports/junit/test__package/vitest.xml");
  await mkdir(path.dirname(report), { recursive: true });
  await Bun.write(report, junitReport);
  const upload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  vi.stubEnv("RUSTC_WRAPPER", "");
  expect(await retainDiagnostics(identity, new Set(), root, upload)).toBe(0);
  expect(upload).toHaveBeenCalledWith({
    ...identity,
    collectionFailed: false,
    turbo: [],
    testTimings: { version: 1, suites: [junitSuite] },
  });
  expect(JSON.stringify(upload.mock.calls)).not.toContain("sentinel");
});

test("a failed timing collection is omitted and never changes the result", async () => {
  vi.stubEnv("RUSTC_WRAPPER", "");
  const root = await repository();
  // A file where the JUnit directory belongs makes the scan fail (ENOTDIR).
  await mkdir(path.join(root, ".ci-reports"));
  await Bun.write(path.join(root, ".ci-reports/junit"), "sentinel-secret");
  const upload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const error = vi.spyOn(console, "error").mockImplementation(vi.fn());
  expect(await retainDiagnostics(identity, new Set(), root, upload)).toBe(0);
  expect(upload).toHaveBeenCalledWith({
    ...identity,
    collectionFailed: false,
    turbo: [],
  });
  expect(error.mock.calls.flat()).toContain(
    "CI test timing collection failed; omitted",
  );
  expect(JSON.stringify(error.mock.calls)).not.toContain("sentinel");
});

test.each([0, 42])(
  "publication failure is reported and keeps task exit %i",
  async (exitCode) => {
    const root = await repository();
    const error = vi.spyOn(console, "error").mockImplementation(vi.fn());
    const upload = vi
      .fn<() => Promise<void>>()
      .mockRejectedValue(new Error("sentinel-secret"));
    expect(
      await retainDiagnostics(
        { ...identity, exitCode },
        new Set(),
        root,
        upload,
      ),
    ).toBe(exitCode);
    expect(error.mock.calls.flat()).toContain(
      "CI_DIAGNOSTICS_FAILED stage=publish error=Error",
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain("sentinel");
  },
);

test("malformed summaries publish explicit failure metadata without parser values", async () => {
  const root = await repository();
  await Bun.write(
    path.join(root, ".turbo/runs/invalid.json"),
    JSON.stringify({ id: "sentinel-secret" }),
  );
  const upload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const error = vi.spyOn(console, "error").mockImplementation(vi.fn());
  vi.stubEnv("RUSTC_WRAPPER", "");
  expect(
    await retainDiagnostics(
      { ...identity, exitCode: 42 },
      new Set(),
      root,
      upload,
    ),
  ).toBe(42);
  expect(upload).toHaveBeenCalledWith({
    ...identity,
    exitCode: 42,
    collectionFailed: true,
    turbo: [],
    testTimings: noSuites,
  });
  expect(JSON.stringify(error.mock.calls)).not.toContain("sentinel");
});

test("invalid input hashes fail collection explicitly instead of publishing partial audit evidence", async () => {
  vi.stubEnv("RUSTC_WRAPPER", "");
  const root = await repository();
  const raw = summary();
  const task = raw.tasks[0];
  if (task === undefined) throw new Error("Missing fixture task");
  await Bun.write(
    path.join(root, ".turbo/runs/invalid-input.json"),
    JSON.stringify({
      ...raw,
      tasks: [{ ...task, inputs: { "source.ts": "sentinel-invalid-digest" } }],
    }),
  );
  const upload = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const error = vi.spyOn(console, "error").mockImplementation(vi.fn());
  expect(await retainDiagnostics(identity, new Set(), root, upload)).toBe(0);
  expect(error.mock.calls.flat()).toContainEqual(
    expect.stringMatching(/^CI_DIAGNOSTICS_FAILED stage=collect error=\w+$/u),
  );
  expect(upload).toHaveBeenCalledWith({
    ...identity,
    collectionFailed: true,
    turbo: [],
    testTimings: noSuites,
  });
  expect(JSON.stringify(error.mock.calls)).not.toContain("sentinel");
});

async function runWrapper(
  root: string,
  entrypoint: string,
  command: string[],
  options?: { mode: string[]; env: Record<string, string>; input?: string },
) {
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-install",
      entrypoint,
      ...(options?.mode ?? ["verify", "--"]),
      ...command,
    ],
    {
      cwd: root,
      stdin:
        options?.input === undefined ? "ignore" : new Blob([options.input]),
      stdout: "pipe",
      stderr: "pipe",
      env: options?.env ?? {
        CI_PIPELINE_NUMBER: "123",
        CI_COMMIT_SHA: "a".repeat(40),
      },
      windowsHide: true,
    },
  );
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exit };
}

const scratchBenchmark = {
  CI_PIPELINE_NUMBER: "123",
  CI_COMMIT_SHA: "a".repeat(40),
  CI_BENCHMARK_FEATURE: "scratch",
  CI_BENCHMARK_SOURCE: "a".repeat(40),
  CI_BENCHMARK_PROFILE: "verify",
  CI_BENCHMARK_VARIANT: "baseline",
};

test.each<{
  mode: string[];
  env?: Record<string, string>;
  message: string;
}>([
  { mode: ["invalid"], message: "Usage: run-with-diagnostics.ts" },
  {
    mode: ["verify", "--", "unused"],
    message: "require a pipeline number and full commit SHA",
  },
  {
    // Accepted as a diagnostics kind: the failure is past the usage check.
    mode: ["verify-extended", "--", "unused"],
    message: "require a pipeline number and full commit SHA",
  },
  {
    // Scratch benchmark resources stay verify-only.
    mode: ["verify-extended", "--", "unused"],
    env: scratchBenchmark,
    message: "Invalid scratch benchmark resource request",
  },
  {
    mode: ["--retain", '{"pipeline":"sentinel-secret"}', "[]"],
    message: "CI_DIAGNOSTICS_FAILED stage=bootstrap error=ZodError",
  },
])(
  "reports safe wrapper errors and hides rejected values: $mode.0 $message",
  async ({ mode, env, message }) => {
    const { stderr, exit } = await runWrapper(
      await repository(),
      new URL("../../ci/run-with-diagnostics.ts", import.meta.url).pathname,
      [],
      { mode, env: env ?? { CI_PIPELINE_NUMBER: "", CI_COMMIT_SHA: "" } },
    );
    expect(exit).toBe(1);
    expect(stderr).toContain(message);
    expect(stderr).not.toContain("sentinel-secret");
  },
);

test.each([
  { script: "process.exit(0)", expected: 0 },
  { script: 'process.kill(process.pid, "SIGKILL")', expected: 137 },
])(
  "a wrapper whose diagnostics cannot start exits $expected like its command",
  async ({ script, expected }) => {
    // The fixture has no installed dependencies, so retention cannot load zod.
    const root = await repository();
    const { stderr, exit } = await runWrapper(
      root,
      await wrapperFixture(root),
      [process.execPath, "-e", script],
    );
    expect(stderr).toContain("CI_DIAGNOSTICS_FAILED stage=bootstrap error=");
    expect(exit).toBe(expected);
  },
);

test("wrapper forwards command output and preserves its exit without upload credentials", async () => {
  const root = await repository();
  const { stdout, stderr, exit } = await runWrapper(
    root,
    new URL("../../ci/run-with-diagnostics.ts", import.meta.url).pathname,
    [process.execPath, "-e", "console.log('child-output'); process.exit(42)"],
  );
  expect(stdout).toContain("child-output");
  expect(stderr).toContain("CI_DIAGNOSTICS_FAILED stage=publish error=");
  expect(exit).toBe(42);
});

async function wrapperFixture(root: string) {
  const entrypoint = path.join(root, "scripts/ci/run-with-diagnostics.ts");
  const library = path.join(root, "scripts/lib/ci");
  await mkdir(path.dirname(entrypoint), { recursive: true });
  await mkdir(library, { recursive: true });
  await cp(
    new URL("../../ci/run-with-diagnostics.ts", import.meta.url),
    entrypoint,
  );
  await cp(
    new URL("../../ci/benchmark-resources.ts", import.meta.url),
    path.join(root, "scripts/ci/benchmark-resources.ts"),
  );
  await cp(
    new URL("task-diagnostics.ts", import.meta.url),
    path.join(library, "task-diagnostics.ts"),
  );
  await cp(
    new URL("workspace-usage.ts", import.meta.url),
    path.join(library, "workspace-usage.ts"),
  );
  await mkdir(path.join(library, "timings"), { recursive: true });
  await cp(
    new URL("timings/test-timings.ts", import.meta.url),
    path.join(library, "timings", "test-timings.ts"),
  );
  // Fake only the object-store boundary; the wrapper and collector run as
  // real subprocesses from a checkout with no installed dependencies.
  await Bun.write(
    path.join(library, "ci-handoff.ts"),
    `export async function writeJsonHandoff(key, report) {
      await Bun.write("published-key", key);
      await Bun.write("published.json", JSON.stringify(report));
    }`,
  );
  return entrypoint;
}

test.each([
  { exitCode: 0, workflow: "verify" },
  { exitCode: 42, workflow: "verify-extended" },
  { exitCode: 0, workflow: "playwright-e2e", partition: "primary" },
  { exitCode: 0, workflow: "playwright-apps-e2e", partition: "apps" },
  { exitCode: 42, workflow: "playwright-media-e2e", partition: "media" },
])(
  "collects in a fresh process after the child installs dependencies and exits $exitCode ($workflow)",
  async ({ exitCode, workflow, partition }) => {
    const root = await repository();
    const entrypoint = await wrapperFixture(root);
    const dependencies = new URL("../../node_modules", import.meta.url)
      .pathname;
    const browserSelection =
      partition === undefined
        ? undefined
        : {
            base: null,
            mode: "all",
            partition,
            targets: [
              {
                package:
                  partition === "media"
                    ? "@shepherdjerred/media"
                    : "@shepherdjerred/tracker",
                cache: "NOT_RUN",
              },
            ],
          };
    const writeBrowserReport =
      browserSelection === undefined
        ? ""
        : `await Bun.write("playwright-selection-report.json", ${JSON.stringify(JSON.stringify(browserSelection))});`;
    const install = `
      import { mkdir, symlink } from "node:fs/promises";
      await symlink(${JSON.stringify(dependencies)}, "scripts/node_modules");
      await Bun.write(".turbo/runs/child.json", ${JSON.stringify(JSON.stringify(summary()))});
      await mkdir(".ci-reports/junit/test__package", { recursive: true });
      await Bun.write(".ci-reports/junit/test__package/vitest.xml", ${JSON.stringify(junitReport)});
      ${writeBrowserReport}
      process.exit(${String(exitCode)});
    `;
    // Neither scratch nor Git metadata can provide a transfer directory. A
    // metadata file also exercises a normal Git worktree checkout shape.
    await rm(path.join(root, ".git"), { recursive: true });
    await Bun.write(path.join(root, ".git"), "gitdir: ../external-git\n");
    const { stdout, stderr, exit } = await runWrapper(
      root,
      entrypoint,
      [process.execPath, "-e", install],
      {
        mode: [workflow, "--"],
        env: {
          CI_PIPELINE_NUMBER: "123",
          CI_COMMIT_SHA: "a".repeat(40),
          TMPDIR: path.join(root, "unavailable-scratch"),
        },
      },
    );
    expect(stderr).toBe("");
    expect(stdout).toContain(
      `CI task diagnostics: ci-handoff/123/diagnostics-${workflow}.json`,
    );
    expect(await Bun.file(path.join(root, "published-key")).text()).toBe(
      `diagnostics-${workflow}`,
    );
    expect(exit).toBe(exitCode);
    const report = TaskDiagnosticsSchema.parse(
      await Bun.file(path.join(root, "published.json")).json(),
    );
    expect(report).toMatchObject({
      pipeline: "123",
      workflow,
      exitCode,
      collectionFailed: false,
      turbo: [{ id: "run-one" }],
      workspaceUsage: expect.objectContaining({ version: 1 }),
      testTimings: { version: 1, suites: [junitSuite] },
    });
    expect(report.browserSelection).toEqual(browserSelection);
    expect(JSON.stringify(report)).not.toContain("sentinel");
  },
);

test("stdin transfer retains a resource history larger than Linux's argv limit", async () => {
  const root = await repository();
  const entrypoint = await wrapperFixture(root);
  await symlink(
    new URL("../../node_modules", import.meta.url).pathname,
    path.join(root, "scripts/node_modules"),
  );
  const samples = Array.from({ length: 500 }, (_, index) => ({
    at: 100 + index * 10_000,
    memory: {
      currentBytes: 100,
      peakBytes: 200,
      limitBytes: 1000,
      limitHits: 0,
      oomEvents: 0,
      oomKills: 0,
    },
    filesystems: ["/woodpecker/tmp", "/woodpecker/gradle"].map((directory) => ({
      path: directory,
      filesystem: "tmpfs",
      capacityBytes: 1024,
      usedBytes: 512,
      availableBytes: 512,
    })),
  }));
  const input = JSON.stringify({
    identity: {
      ...identity,
      benchmarkResources: {
        version: 1,
        variant: "candidate",
        intervalMs: 10_000,
        collectionFailed: false,
        samples,
      },
    },
    previous: [],
  });
  expect(Buffer.byteLength(input)).toBeGreaterThan(128 * 1024);
  const { exit, stderr } = await runWrapper(root, entrypoint, [], {
    mode: ["--retain-stdin"],
    env: {},
    input,
  });
  expect(exit).toBe(0);
  expect(stderr).toBe("");
  const report = TaskDiagnosticsSchema.parse(
    await Bun.file(path.join(root, "published.json")).json(),
  );
  expect(report.benchmarkResources?.samples).toEqual(samples);
});

test("stdin transfer rejects oversized evidence before parsing", async () => {
  await expect(
    readDiagnosticInput(new Blob(["x".repeat(1024 * 1024 + 1)]).stream()),
  ).rejects.toThrow("Diagnostic payload too large");
});

async function retainWithRustcWrapper(root: string, wrapperPath: string) {
  vi.stubEnv("RUSTC_WRAPPER", wrapperPath);
  const upload = vi
    .fn<NonNullable<Parameters<typeof retainDiagnostics>[3]>>()
    .mockResolvedValue(undefined);
  expect(await retainDiagnostics(identity, new Set(), root, upload)).toBe(0);
  expect(upload).toHaveBeenCalledTimes(1);
  return upload.mock.calls[0]?.[0];
}

test("best-effort sccache collection captures JSON stats when RUSTC_WRAPPER=sccache and redacts URL credentials", async () => {
  const root = await repository();
  const fakeBinDir = path.join(root, "bin");
  await mkdir(fakeBinDir, { recursive: true });
  const fakeSccache = path.join(fakeBinDir, "sccache");
  await Bun.write(
    fakeSccache,
    String.raw`#!/bin/sh
if [ "$1" = "--show-stats" ] && [ "$2" = "--stats-format=json" ]; then
  printf '%s\n' '{"stats":{"compile_requests":8,"cache_hits":{"counts":{"Rust":7}},"cache_writes":1},"cache_location":"Webdav: https://ci-main:sentinel-secret@ci-cache.tailnet-1a49.ts.net/sccache/","version":"0.19.0"}'
  exit 0
fi
exit 1
`,
  );
  await chmod(fakeSccache, 0o755);

  const retained = await retainWithRustcWrapper(root, fakeSccache);
  expect(retained).toEqual({
    ...identity,
    collectionFailed: false,
    turbo: [],
    testTimings: noSuites,
    sccache: {
      stats: {
        compile_requests: 8,
        cache_hits: { counts: { Rust: 7 } },
        cache_writes: 1,
      },
      cache_location: "Webdav: https://ci-cache.tailnet-1a49.ts.net/sccache/",
      version: "0.19.0",
    },
  });
  expect(JSON.stringify(retained)).not.toContain("sentinel-secret");
});

test("best-effort sccache collection never fails diagnostics when sccache is absent or stopped", async () => {
  const root = await repository();
  const retained = await retainWithRustcWrapper(
    root,
    path.join(root, "missing/sccache"),
  );
  expect(retained).toEqual({
    ...identity,
    collectionFailed: false,
    turbo: [],
    testTimings: noSuites,
  });
});
