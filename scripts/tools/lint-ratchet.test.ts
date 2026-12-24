import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
  touchesRuleSources,
} from "./lint-ratchet.ts";
import { runRatchet } from "./ratchet-run.ts";
import { readBaseline } from "./value-ratchet.ts";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..");
const OXLINT = oxlintBinary(REPO_ROOT);
const PLUGIN = path.join(REPO_ROOT, CUSTOM_RULES_PLUGIN);
const RULE = "custom-rules/no-use-effect";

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
    expect(describeCounts(current)).toEqual([
      `lint-ratchet: ${RULE} 3 finding(s) in 2 file(s)`,
    ]);
  });

  test("a diagnostic for no configured rule throws", () => {
    expect(() =>
      buildCountValues(
        [{ code: "react(refs)", filename: "a.tsx", message: "" }],
        new Set(["a.tsx"]),
      ),
    ).toThrow(/unexpected diagnostic react\(refs\)/u);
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
    expect(await readFile(baselinePath, "utf8")).toBe(
      `{\n  "${RULE}": {\n    "src/aliased.ts": 2,\n    "src/app.tsx": 1\n  }\n}\n`,
    );
  });

  test("an unknown rule in --allow-increase is rejected", async () => {
    await expect(
      invoke(["--update", "--allow-increase=custom-rules/no-such-rule"]),
    ).rejects.toThrow(/unknown argument/u);
  });

  test("a rule that silently fails to load fails the rule-count assertion", async () => {
    const config = lintProbeConfig(PLUGIN);
    // A rule whose plugin is not enabled loads as nothing and reports nothing.
    config.rules["react/refs"] = ["error"];
    await expect(
      runProbe({
        name: LINT_RATCHET_SPEC.name,
        oxlint: OXLINT,
        cwd: root,
        config,
        lintTargets: ["src"],
      }),
    ).rejects.toThrow(/lint-ratchet: oxlint loaded 1 rules, expected 2/u);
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
});
