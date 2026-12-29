import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { oxlintBinary, runProbe } from "./cap-ratchet.ts";
import {
  buildCountValues,
  CUSTOM_RULES_PLUGIN,
  describeCounts,
  LINT_RATCHET_BASELINE_FILE,
  LINT_RATCHET_SPEC,
  lintProbeConfig,
  measureCounts,
  PROBATION_RULES,
  runLintRatchet,
  testLintProbeConfig,
  touchesRuleSources,
  validateSourceEntryPoints,
} from "./lint-ratchet.ts";
import { runRatchet } from "./ratchet-run.ts";
import { readBaseline } from "./value-ratchet.ts";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..");
const OXLINT = oxlintBinary(REPO_ROOT);
const PLUGIN = path.join(REPO_ROOT, CUSTOM_RULES_PLUGIN);
const RULE = "custom-rules/no-use-effect";
const RENDER_RULE = "custom-rules/no-render-phase-updates";

describe("buildCountValues", () => {
  test("counts each rule per tracked file and drops untracked files", () => {
    const current = buildCountValues(
      [
        { code: "custom-rules(no-use-effect)", filename: "a.tsx", message: "" },
        { code: "custom-rules(no-use-effect)", filename: "a.tsx", message: "" },
        { code: "custom-rules(no-use-effect)", filename: "b.ts", message: "" },
        { code: "custom-rules(no-use-effect)", filename: "c.ts", message: "" },
      ],
      new Set(["a.tsx", "b.ts"]),
    );
    expect(Object.fromEntries(current.get(RULE) ?? [])).toEqual({
      "a.tsx": 2,
      "b.ts": 1,
    });
    expect(describeCounts(current)).toContain(
      `lint-ratchet: ${RULE} 3 finding(s) in 2 file(s)`,
    );
  });

  test("a diagnostic for no configured rule throws", () => {
    expect(() =>
      buildCountValues(
        [{ code: "react(jsx-key)", filename: "a.tsx", message: "" }],
        new Set(["a.tsx"]),
      ),
    ).toThrow(/unexpected diagnostic react\(jsx-key\)/u);
    expect(
      buildCountValues(
        [{ code: "eslint(complexity)", filename: "a.ts", message: "" }],
        new Set(["a.ts"]),
        ["complexity"],
      )
        .get("complexity")
        ?.get("a.ts"),
    ).toBe(1);
  });

  test("every probation rule has a baseline section, even when empty", () => {
    expect([...buildCountValues([], new Set()).keys()]).toEqual([
      ...PROBATION_RULES,
    ]);
  });
});

test("a change to the rules' source is judged against the whole tree", () => {
  expect(
    touchesRuleSources(
      new Set(["packages/oxlint-config/src/rules/no-use-effect.ts"]),
    ),
  ).toBe(true);
  expect(
    touchesRuleSources(new Set(["packages/oxlint-config/package.json"])),
  ).toBe(true);
  expect(touchesRuleSources(new Set(["scripts/tools/lint-ratchet.ts"]))).toBe(
    true,
  );
  expect(touchesRuleSources(new Set(["packages/a/src/app.tsx"]))).toBe(false);
});

const EFFECT = 'import { useEffect } from "react";';

function component(effects: number): string {
  return [
    EFFECT,
    "export function App(): null {",
    ...Array.from({ length: effects }, () => "  useEffect(() => {}, []);"),
    "  return null;",
    "}",
    "",
  ].join("\n");
}

/** Hook bodies that violate one rule on probation exactly once each. */
const SEEDED_VIOLATIONS: readonly [rule: string, body: string][] = [
  [
    RENDER_RULE,
    "  const [count, setCount] = useState(0);\n  if (count !== value.count) { setCount(value.count); }\n  return count;",
  ],
  [RENDER_RULE, "  queueMicrotask(() => {});\n  return value.count;"],
  [
    "react/immutability",
    "  const [state] = useState({ count: 0 });\n  state.count = value.count;\n  return state.count;",
  ],
  [
    "react/purity",
    "  const [count] = useState(value.count);\n  return count + Date.now();",
  ],
  [
    "react/refs",
    "  const latest = useRef(0);\n  latest.current = value.count;\n  return value.count;",
  ],
  [
    "react/set-state-in-effect",
    "  const [count, setCount] = useState(0);\n  useEffect(() => { setCount(value.count); }, [value.count]);\n  return count;",
  ],
];

/** JSX that violates one accessibility rule on probation exactly once each. */
const SEEDED_MARKUP: readonly [rule: string, markup: string][] = [
  ["jsx-a11y/media-has-caption", '<video src="/clip.mp4" />'],
  ["jsx-a11y/no-autofocus", '<input aria-label="Name" autoFocus />'],
];

/** Non-test non-hook files that violate one rule on probation exactly once each. */
const SEEDED_SOURCES: readonly [rule: string, file: string, source: string][] =
  [
    [
      "custom-rules/no-re-exports",
      "src/alias.ts",
      'import * as ns from "./local.ts";\nexport const X = ns.X;\n',
    ],
  ];

/** Test files that violate one test-only rule on probation exactly once each. */
const SEEDED_TESTS: readonly [rule: string, source: string][] = [
  [
    "vitest/expect-expect",
    'import { test } from "vitest";\ntest("empty", () => {});\n',
  ],
];

function hook(body: string): string {
  return [
    'import { useEffect, useRef, useState } from "react";',
    "export function useBad(value: { count: number }): number {",
    body,
    "}",
    "",
  ].join("\n");
}

/**
 * Each seeded source and the files it is written to: hooks go in a hook file
 * and a component, markup in a component.
 */
const SEEDED_FILES = [
  ...SEEDED_VIOLATIONS.map(
    ([rule, body]) =>
      [rule, ["src/use-bad.ts", "src/bad.tsx"], hook(body)] as const,
  ),
  ...SEEDED_MARKUP.map(
    ([rule, markup]) =>
      [
        rule,
        ["src/bad.tsx"],
        `export function Bad() {\n  return ${markup};\n}\n`,
      ] as const,
  ),
  ...SEEDED_SOURCES.map(
    ([rule, file, source]) => [rule, [file], source] as const,
  ),
  ...SEEDED_TESTS.map(
    ([rule, source]) => [rule, ["src/bad.test.ts"], source] as const,
  ),
];

/**
 * The real binary and the built plugin on a fixture tree: the gate's negative
 * fixtures. One test starts oxlint up to eight times, which passes the default
 * 5 s limit on a busy CI node.
 */
describe("count pass", { timeout: 60_000 }, () => {
  let root = "";
  let baselinePath = "";
  const tracked = new Set<string>();

  async function fixture(file: string, text: string): Promise<void> {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
    tracked.add(file);
  }

  async function invoke(
    argv: string[],
  ): Promise<{ code: number; output: string }> {
    const lines: string[] = [];
    const code = await runRatchet({
      spec: LINT_RATCHET_SPEC,
      baselinePath,
      argv: ["--all", ...argv],
      measure: async () =>
        measureCounts({
          oxlint: OXLINT,
          cwd: root,
          pluginPath: PLUGIN,
          lintTargets: ["src"],
          tracked,
        }),
      changeScope: () => Promise.reject(new Error("not diff-scoped")),
      log: (line) => lines.push(line),
    });
    return { code, output: lines.join("\n") };
  }

  async function exitCode(argv: string[]): Promise<number> {
    const { code } = await invoke(argv);
    return code;
  }

  async function seed(): Promise<void> {
    expect(await exitCode(["--update", `--allow-increase=${RULE}`])).toBe(0);
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "lint-ratchet-"));
    baselinePath = path.join(root, LINT_RATCHET_BASELINE_FILE);
    tracked.clear();
    await fixture("src/app.tsx", component(2));
    await fixture(
      "src/aliased.ts",
      [
        'import React, { useLayoutEffect as layout } from "react";',
        "export function useSize(): void {",
        "  layout(() => {});",
        "  React.useEffect(() => {}, []);",
        "}",
        "",
      ].join("\n"),
    );
    await fixture(
      "src/local.ts",
      "function useEffect(run: () => void): void { run(); }\nuseEffect(() => {});\n",
    );
    await fixture("src/app.test.tsx", component(3));
    await writeFile(path.join(root, "src/untracked.tsx"), component(1));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("counts imported effects per tracked non-test file", async () => {
    const current = await measureCounts({
      oxlint: OXLINT,
      cwd: root,
      pluginPath: PLUGIN,
      lintTargets: ["src"],
      tracked,
    });
    expect(Object.fromEntries(current.get(RULE) ?? [])).toEqual({
      "src/aliased.ts": 2,
      "src/app.tsx": 2,
    });
  });

  test("a seeded effect fails, and only --allow-increase records it", async () => {
    const unseeded = await invoke(["--update"]);
    expect(unseeded.code).toBe(1);
    expect(unseeded.output).toContain(
      `REFUSED ${RULE} src/app.tsx: [2] exceeds allowed [none]`,
    );
    await seed();
    expect(await exitCode([])).toBe(0);

    await writeFile(path.join(root, "src/app.tsx"), component(3));
    const grown = await invoke([]);
    expect(grown.code).toBe(1);
    expect(grown.output).toContain(
      `FAIL ${RULE} src/app.tsx grew: 3 > 2 allowed`,
    );

    await fixture("src/new.tsx", component(1));
    const added = await invoke([]);
    expect(added.code).toBe(1);
    expect(added.output).toContain(`FAIL ${RULE} new offender src/new.tsx: 1`);

    const refused = await invoke(["--update"]);
    expect(refused.code).toBe(1);
    expect(refused.output).toContain(
      `REFUSED ${RULE} src/app.tsx: [3] exceeds allowed [2]`,
    );
    expect(refused.output).toContain(
      `REFUSED ${RULE} src/new.tsx: [1] exceeds allowed [none]`,
    );

    expect(await exitCode(["--update", `--allow-increase=${RULE}`])).toBe(0);
    const recorded = await readBaseline(baselinePath);
    expect(Object.fromEntries(recorded.values.get(RULE) ?? [])).toEqual({
      "src/aliased.ts": 2,
      "src/app.tsx": 3,
      "src/new.tsx": 1,
    });
    expect(await exitCode([])).toBe(0);
  });

  test("a removed effect fails until --update lowers the count", async () => {
    await seed();
    await writeFile(path.join(root, "src/app.tsx"), component(1));
    const improved = await invoke([]);
    expect(improved.code).toBe(1);
    expect(improved.output).toContain(
      `FAIL ${RULE} src/app.tsx improved to 1 (baseline 2)`,
    );
    expect(await exitCode(["--update"])).toBe(0);
    expect(await exitCode([])).toBe(0);
    const recorded = await readBaseline(baselinePath);
    expect(Object.fromEntries(recorded.values.get(RULE) ?? [])).toEqual({
      "src/aliased.ts": 2,
      "src/app.tsx": 1,
    });
  });

  test("an unknown rule in --allow-increase is rejected", async () => {
    await expect(
      invoke(["--update", "--allow-increase=custom-rules/no-such-rule"]),
    ).rejects.toThrow(/unknown argument/u);
  });

  test.each(SEEDED_FILES)(
    "%s fails on a seeded violation",
    async (rule, files, source) => {
      await seed();
      for (const file of files) {
        await fixture(file, source);
      }
      const { code, output } = await invoke([]);
      expect(code).toBe(1);
      for (const file of files) {
        expect(output).toContain(`FAIL ${rule} new offender ${file}: 1`);
      }
    },
  );

  test("rules that silently fail to load fail the rule-count assertion", async () => {
    // Without their plugin the native rules load as nothing and report nothing.
    const config = { ...lintProbeConfig(PLUGIN), plugins: [] };
    await expect(
      runProbe({
        name: LINT_RATCHET_SPEC.name,
        oxlint: OXLINT,
        cwd: root,
        config,
        lintTargets: ["src"],
      }),
    ).rejects.toThrow(/lint-ratchet: oxlint loaded 3 rules, expected 9/u);
  });

  test("a plugin without a probation rule fails the probe", async () => {
    const stale = path.join(root, "stale-plugin.js");
    await writeFile(
      stale,
      [
        `import plugin from ${JSON.stringify(pathToFileURL(PLUGIN).href)};`,
        `const { "no-render-phase-updates": dropped, ...rules } = plugin.rules;`,
        "export default { ...plugin, rules };",
        "",
      ].join("\n"),
    );
    await expect(
      measureCounts({
        oxlint: OXLINT,
        cwd: root,
        pluginPath: stale,
        lintTargets: ["src"],
        tracked,
      }),
    ).rejects.toThrow(/no-render-phase-updates/u);
  });

  test("a plugin that does not exist fails the probe", async () => {
    await expect(
      measureCounts({
        oxlint: OXLINT,
        cwd: root,
        pluginPath: path.join(root, "missing-plugin.js"),
        lintTargets: ["src"],
        tracked,
      }),
    ).rejects.toThrow(/lint-ratchet: oxlint probe failed/u);
  });
});

test("every rule on probation has a seeded violation", () => {
  const seeded = new Set([
    RULE,
    ...SEEDED_VIOLATIONS.map(([rule]) => rule),
    ...SEEDED_MARKUP.map(([rule]) => rule),
    ...SEEDED_SOURCES.map(([rule]) => rule),
    ...SEEDED_TESTS.map(([rule]) => rule),
  ]);
  expect([...seeded].toSorted()).toEqual([...PROBATION_RULES].toSorted());
});

/** The command on a committed fixture repository, as CI runs it. */
describe("runLintRatchet", { timeout: 60_000 }, () => {
  let root = "";

  async function git(...args: string[]): Promise<void> {
    const child = Bun.spawn(["git", ...args], {
      cwd: root,
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stderr, exitCode] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
    }
  }

  async function write(file: string, text: string): Promise<void> {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  }

  async function check(
    argv: string[],
    pluginPath = PLUGIN,
  ): Promise<{ code: number; output: string }> {
    const lines: string[] = [];
    const code = await runLintRatchet({
      repoRoot: root,
      argv,
      env: { CI_CHANGED_BASE: "HEAD" },
      log: (line) => lines.push(line),
      oxlint: OXLINT,
      pluginPath,
      lintTargets: ["packages", "scripts"],
    });
    return { code, output: lines.join("\n") };
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "lint-ratchet-repo-"));
    await git("init", "--quiet", "--initial-branch=main");
    await git("config", "user.email", "test@example.com");
    await git("config", "user.name", "Test");
    await git("config", "commit.gpgsign", "false");
    await write("packages/a/src/app.tsx", component(1));
    await write("packages/b/src/other.tsx", component(2));
    await write("scripts/tools/lint-ratchet.ts", "export {};\n");
    await write(
      LINT_RATCHET_BASELINE_FILE,
      `{\n  "${RULE}": {\n    "packages/a/src/app.tsx": 1,\n    "packages/b/src/other.tsx": 2\n  }\n}\n`,
    );
    await git("add", ".");
    await git("commit", "--quiet", "--message", "fixture");
  }, 60_000);

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("passes on the committed tree and judges only changed files", async () => {
    const clean = await check([]);
    expect(clean.code).toBe(0);
    expect(clean.output).toContain(`${RULE} 3 finding(s) in 2 file(s)`);
    expect(clean.output).toContain("judging 0 file(s) changed since");

    await write("packages/a/src/app.tsx", component(2));
    const grown = await check([]);
    expect(grown.code).toBe(1);
    expect(grown.output).toContain("judging 1 file(s) changed since");
    expect(grown.output).toContain(
      `FAIL ${RULE} packages/a/src/app.tsx grew: 2 > 1 allowed`,
    );
  });

  test("a change to the rules judges every file", async () => {
    await write("packages/b/src/other.tsx", component(3));
    await git("add", ".");
    await git("commit", "--quiet", "--message", "drift");
    await write("scripts/tools/lint-ratchet.ts", "export const x = 1;\n");
    const result = await check([]);
    expect(result.output).toContain("the change touches the rules");
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `FAIL ${RULE} packages/b/src/other.tsx grew`,
    );
  });

  test("a missing plugin build fails before measuring", async () => {
    await expect(
      check([], path.join(root, "missing/plugin.js")),
    ).rejects.toThrow(/plugin\.js is missing; run `bunx turbo run build/u);
  });

  test("validateSourceEntryPoints rejects missing files and globs", async () => {
    await write(
      "packages/a/package.json",
      JSON.stringify({
        name: "a",
        sourceEntryPoints: ["src/missing.ts", "src/*.ts"],
      }),
    );
    await expect(
      validateSourceEntryPoints(root, new Set(["packages/a/package.json"])),
    ).rejects.toThrow(/src\/missing\.ts.*does not exist/u);
  });
});

describe("vitest/expect-expect probe", { timeout: 60_000 }, () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "lint-ratchet-vitest-"));
    await mkdir(path.join(root, "src"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("passes on expect and configured assertion helpers, fails on empty test", async () => {
    await writeFile(
      path.join(root, "src/good.test.ts"),
      [
        'import { expect, test } from "vitest";',
        "function assertValid(x: number): void { expect(x).toBeGreaterThan(0); }",
        "function verifyState(x: number): void { expect(x).toBe(1); }",
        "function checkValue(x: number): void { expect(x).toBe(1); }",
        "function expectMatch(x: number): void { expect(x).toBe(1); }",
        'test("direct expect", () => { expect(1).toBe(1); });',
        'test("assert helper", () => { assertValid(1); });',
        'test("verify helper", () => { verifyState(1); });',
        'test("check helper", () => { checkValue(1); });',
        'test("expect helper", () => { expectMatch(1); });',
        "",
      ].join("\n"),
    );
    await writeFile(
      path.join(root, "src/bad.test.ts"),
      'import { test } from "vitest";\ntest("empty", () => {});\n',
    );
    const current = await measureCounts({
      oxlint: OXLINT,
      cwd: root,
      pluginPath: PLUGIN,
      lintTargets: ["src"],
      tracked: new Set(["src/good.test.ts", "src/bad.test.ts"]),
      rules: ["vitest/expect-expect"],
    });
    expect(
      Object.fromEntries(current.get("vitest/expect-expect") ?? []),
    ).toEqual({ "src/bad.test.ts": 1 });
  });

  test("fails the rule-count assertion when vitest plugin is missing", async () => {
    await writeFile(
      path.join(root, "src/sample.test.ts"),
      'import { test } from "vitest";\ntest("empty", () => {});\n',
    );
    const testConfig = {
      ...testLintProbeConfig(),
      overrides: (testLintProbeConfig().overrides ?? []).map((override) => ({
        ...override,
        plugins: [],
      })),
    };
    await expect(
      runProbe({
        name: LINT_RATCHET_SPEC.name,
        oxlint: OXLINT,
        cwd: root,
        config: testConfig,
        ignorePatterns: [],
        lintTargets: ["src"],
      }),
    ).rejects.toThrow(/lint-ratchet: oxlint loaded 0 rules, expected 1/u);
  });
});
