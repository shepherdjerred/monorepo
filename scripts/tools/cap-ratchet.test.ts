import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import {
  buildCapValues,
  CAP_BASELINE_FILE,
  CAP_SPEC,
  capKeyGroup,
  capProbeConfig,
  measureCaps,
  parseDiagnostic,
  runProbe,
  trackedFiles,
  type Diagnostic,
} from "./cap-ratchet.ts";
import { resolveChangeScope } from "./change-scope.ts";
import { runRatchet } from "./ratchet-run.ts";
import {
  compareToBaseline,
  parseBaseline,
  serializeBaseline,
  type ChangeScope,
  type RatchetValues,
} from "./value-ratchet.ts";

const OXLINT = path.join(
  import.meta.dirname,
  "../../packages/oxlint-config/node_modules/.bin/oxlint",
);

function diagnostic(code: string, message: string, help?: string): Diagnostic {
  return {
    code: `eslint(${code})`,
    filename: "packages/x/src/a.ts",
    message,
    help,
  };
}

function entries(
  current: RatchetValues,
): Record<string, Record<string, number>> {
  return Object.fromEntries(
    [...current].map(([rule, ruleValues]) => [
      rule,
      Object.fromEntries(ruleValues),
    ]),
  );
}

describe("parseDiagnostic", () => {
  test.each([
    "function",
    "async function",
    "method",
    "async method",
    "private method",
    "private async method",
    "public method",
    "constructor",
  ])("parses a named %s", (kind) => {
    expect(
      parseDiagnostic(
        diagnostic(
          "complexity",
          `${kind} \`run\` has a complexity of 17. Maximum allowed is 15.`,
        ),
      ),
    ).toEqual({
      rule: "complexity",
      file: "packages/x/src/a.ts",
      name: "run",
      value: 17,
    });
  });

  test("parses each of the four message formats", () => {
    expect(
      [
        diagnostic(
          "complexity",
          "async function has a complexity of 16. Maximum allowed is 15.",
        ),
        diagnostic(
          "max-lines-per-function",
          "The function `main` has too many lines (240). Maximum allowed is 200.",
        ),
        diagnostic(
          "max-depth",
          "Blocks are nested too deeply (5). Maximum allowed is 3.",
        ),
        diagnostic(
          "max-lines",
          "File has too many lines (512).",
          "Maximum allowed is 400.",
        ),
      ].map((item) => parseDiagnostic(item)),
    ).toEqual([
      {
        rule: "complexity",
        file: "packages/x/src/a.ts",
        name: undefined,
        value: 16,
      },
      {
        rule: "max-lines-per-function",
        file: "packages/x/src/a.ts",
        name: "main",
        value: 240,
      },
      {
        rule: "max-depth",
        file: "packages/x/src/a.ts",
        name: undefined,
        value: 5,
      },
      {
        rule: "max-lines",
        file: "packages/x/src/a.ts",
        name: undefined,
        value: 512,
      },
    ]);
  });

  test("an unknown message, rule or maximum throws", () => {
    expect(() =>
      parseDiagnostic(
        diagnostic("complexity", "function `f` is complex (17)."),
      ),
    ).toThrow(/unrecognised/u);
    expect(() =>
      parseDiagnostic(
        diagnostic("max-params", "Function has too many parameters (5)."),
      ),
    ).toThrow(/unexpected rule/u);
    expect(() =>
      parseDiagnostic(
        diagnostic(
          "complexity",
          "function `f` has a complexity of 21. Maximum allowed is 20.",
        ),
      ),
    ).toThrow(/unrecognised/u);
    expect(() =>
      parseDiagnostic(
        diagnostic("max-lines", "File has too many lines (512)."),
      ),
    ).toThrow(/unrecognised/u);
  });
});

describe("buildCapValues", () => {
  test("shared keys get ~2, ~3 in descending order and constructor round-trips", () => {
    const current = buildCapValues([
      { rule: "complexity", file: "a.ts", name: undefined, value: 16 },
      { rule: "complexity", file: "a.ts", name: undefined, value: 19 },
      { rule: "complexity", file: "a.ts", name: undefined, value: 17 },
      { rule: "complexity", file: "a.ts", name: "constructor", value: 18 },
      { rule: "max-depth", file: "a.ts", name: undefined, value: 4 },
      { rule: "max-depth", file: "a.ts", name: undefined, value: 5 },
    ]);
    expect(entries(current)).toEqual({
      complexity: {
        "a.ts#<anonymous>": 19,
        "a.ts#<anonymous>~2": 17,
        "a.ts#<anonymous>~3": 16,
        "a.ts#constructor": 18,
      },
      "max-depth": { "a.ts": 5, "a.ts~2": 4 },
      "max-lines": {},
      "max-lines-per-function": {},
    });
  });

  test("keys group by file", () => {
    expect(capKeyGroup("a/b.ts#<anonymous>~3")).toBe("a/b.ts");
    expect(capKeyGroup("a/b.ts~2")).toBe("a/b.ts");
    expect(capKeyGroup("a/b.ts")).toBe("a/b.ts");
  });
});

function constants(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `export const v${String(index)} = ${String(index)};`,
  );
}

/** The real binary on a fixture tree: the negative fixture for the gate. */
describe("oxlint probe", () => {
  let root = "";
  const tracked = new Set<string>();

  async function fixture(file: string, lines: string[]): Promise<void> {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), `${lines.join("\n")}\n`);
    tracked.add(file);
  }

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "cap-ratchet-"));
    await fixture("src/long.ts", constants(401));
    await fixture("src/complex.ts", [
      "export function branchy(x: number): number {",
      ...Array.from(
        { length: 16 },
        (_, index) => `  if (x === ${String(index)}) return ${String(index)};`,
      ),
      "  return -1;",
      "}",
    ]);
    await fixture("src/deep.ts", [
      "export function deep(x: number): number {",
      "  if (x > 0) { if (x > 1) { if (x > 2) { if (x > 3) { return 4; } } } }",
      "  return 0;",
      "}",
    ]);
    await fixture("src/long-function.ts", [
      "export function longFunction(): number {",
      "  let total = 0;",
      ...Array.from({ length: 197 }, () => "  total += 1;"),
      "  return total;",
      "}",
    ]);
    await fixture("generated/big.ts", constants(401));
    await fixture("src/build/big.ts", constants(401));
    await fixture("src/long.test.ts", constants(401));
    await mkdir(path.join(root, "src/untracked"), { recursive: true });
    await writeFile(
      path.join(root, "src/untracked/big.ts"),
      `${constants(401).join("\n")}\n`,
    );
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("reports each rule, skips generated code and tests, keeps build/ source", async () => {
    const current = await measureCaps({
      oxlint: OXLINT,
      cwd: root,
      lintTargets: ["src", "generated"],
      tracked,
    });
    expect(entries(current)).toEqual({
      complexity: { "src/complex.ts#branchy": 17 },
      "max-depth": { "src/deep.ts": 4 },
      "max-lines": { "src/build/big.ts": 401, "src/long.ts": 401 },
      "max-lines-per-function": { "src/long-function.ts#longFunction": 201 },
    });
    const failures = compareToBaseline(
      CAP_SPEC,
      { targets: new Map(CAP_SPEC.targets), values: new Map() },
      current,
    );
    expect(failures).toHaveLength(5);
    expect(failures.every((line) => line.includes("new offender"))).toBe(true);
  });

  test("a config that fails to load fails the probe", async () => {
    const config = capProbeConfig();
    config.rules["complexty"] = ["error", { max: 15 }];
    await expect(
      runProbe({ oxlint: OXLINT, cwd: root, config, lintTargets: ["src"] }),
    ).rejects.toThrow(/oxlint probe failed/u);
  });

  test("a rule that silently fails to load fails the rule-count assertion", async () => {
    const config = capProbeConfig();
    // A plugin rule whose plugin is not enabled loads as nothing at all.
    config.rules["import/no-cycle"] = ["error", {}];
    await expect(
      runProbe({ oxlint: OXLINT, cwd: root, config, lintTargets: ["src"] }),
    ).rejects.toThrow(/loaded 4 rules, expected 5/u);
  });
});

type Entries = Record<string, Record<string, number>>;

function capValues(record: Entries): RatchetValues {
  return new Map(
    CAP_SPEC.rules.map((rule) => [
      rule,
      new Map(Object.entries(record[rule] ?? {})),
    ]),
  );
}

const CHANGED = "packages/a/src/changed.ts";
const UNTOUCHED = "packages/b/src/untouched.ts";
const RECORDED: Entries = {
  complexity: { [`${CHANGED}#run`]: 18, [`${UNTOUCHED}#go`]: 17 },
  "max-lines": { [UNTOUCHED]: 450 },
};

/**
 * The gate judges only files the change touches. Each case runs the real
 * driver against a baseline file; the change touches `CHANGED` only.
 */
describe("diff-scoped check", () => {
  let directory = "";
  let baselinePath = "";

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "cap-ratchet-scope-"));
    baselinePath = path.join(directory, CAP_BASELINE_FILE);
    await writeFile(
      baselinePath,
      serializeBaseline(CAP_SPEC, capValues(RECORDED)),
    );
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function invoke(
    argv: string[],
    measured: Entries,
    baseRecorded: Entries = RECORDED,
  ): Promise<{ code: number; output: string }> {
    const scope: ChangeScope = {
      base: "0000000",
      groups: new Set([CHANGED]),
      baseBaseline: {
        targets: new Map(CAP_SPEC.targets),
        values: capValues(baseRecorded),
      },
    };
    const lines: string[] = [];
    const code = await runRatchet({
      spec: CAP_SPEC,
      baselinePath,
      argv,
      measure: () => Promise.resolve(capValues(measured)),
      changeScope: () => Promise.resolve(scope),
      log: (line) => lines.push(line),
    });
    return { code, output: lines.join("\n") };
  }

  async function exitCode(argv: string[], measured: Entries): Promise<number> {
    const { code } = await invoke(argv, measured);
    return code;
  }

  const UNTOUCHED_DRIFT: Entries = {
    complexity: { [`${CHANGED}#run`]: 18, [`${UNTOUCHED}#go`]: 25 },
    "max-lines": { [UNTOUCHED]: 470, "packages/b/src/new.ts": 401 },
  };

  test("an unchanged measurement passes", async () => {
    expect(await exitCode([], RECORDED)).toBe(0);
  });

  test("growth in a changed file fails", async () => {
    const result = await invoke([], {
      ...RECORDED,
      complexity: { [`${CHANGED}#run`]: 19, [`${UNTOUCHED}#go`]: 17 },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `FAIL complexity ${CHANGED}#run grew: 19 > 18 allowed`,
    );
  });

  test("a new offender in a changed file fails", async () => {
    const result = await invoke([], {
      ...RECORDED,
      "max-depth": { [CHANGED]: 4 },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `FAIL max-depth new offender ${CHANGED}: 4 > target 3`,
    );
  });

  test("a stale entry for a changed file fails", async () => {
    const result = await invoke([], {
      ...RECORDED,
      complexity: { [`${UNTOUCHED}#go`]: 17 },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `FAIL complexity ${CHANGED}#run is no longer reported (baseline 18)`,
    );
  });

  test("drift in an unchanged file passes by default and fails with --all", async () => {
    const scoped = await invoke([], UNTOUCHED_DRIFT);
    expect(scoped.code).toBe(0);
    expect(scoped.output).toContain("judging 1 file(s) changed since 0000000");
    const whole = await invoke(["--all"], UNTOUCHED_DRIFT);
    expect(whole.code).toBe(1);
    expect(whole.output).toContain(
      `FAIL complexity ${UNTOUCHED}#go grew: 25 > 17 allowed`,
    );
    expect(whole.output).toContain(
      "FAIL max-lines new offender packages/b/src/new.ts: 401 > target 400",
    );
  });

  test("a baseline entry loosened for an unchanged file is judged", async () => {
    await writeFile(
      baselinePath,
      serializeBaseline(
        CAP_SPEC,
        capValues({ ...RECORDED, "max-lines": { [UNTOUCHED]: 499 } }),
      ),
    );
    const result = await invoke([], RECORDED);
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `FAIL max-lines ${UNTOUCHED} improved to 450 (baseline 499)`,
    );
  });

  test("--update refuses growth in a changed file", async () => {
    const before = await readFile(baselinePath, "utf8");
    const result = await invoke(["--update"], {
      ...RECORDED,
      complexity: { [`${CHANGED}#run`]: 19, [`${UNTOUCHED}#go`]: 17 },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(`REFUSED complexity ${CHANGED}`);
    expect(await readFile(baselinePath, "utf8")).toBe(before);
  });

  test("--update records only changed files; --all --update records the tree", async () => {
    const measured: Entries = {
      ...UNTOUCHED_DRIFT,
      complexity: { [`${CHANGED}#run`]: 16, [`${UNTOUCHED}#go`]: 25 },
    };
    expect(await exitCode(["--update"], measured)).toBe(0);
    const scoped = parseBaseline(
      JSON.parse(await readFile(baselinePath, "utf8")),
    );
    expect(Object.fromEntries(scoped.values.get("complexity") ?? [])).toEqual({
      [`${CHANGED}#run`]: 16,
      [`${UNTOUCHED}#go`]: 17,
    });
    expect(await exitCode(["--update", "--all"], measured)).toBe(1);
    expect(
      await exitCode(["--update", "--all", "--allow-increase"], measured),
    ).toBe(0);
    expect(await exitCode(["--all"], measured)).toBe(0);
  });
});

function git(cwd: string, args: string[]): string {
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=cap-ratchet",
      "-c",
      "user.email=cap-ratchet@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

/** A real repository: what the working tree changes against its merge base. */
describe("resolveChangeScope", () => {
  let repo = "";

  async function put(file: string, text: string): Promise<void> {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), text);
  }

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), "cap-ratchet-git-"));
    git(repo, ["init", "--quiet", "--initial-branch=main"]);
    for (const file of ["a.ts", "b.ts", "d.ts", "f.ts"]) {
      await put(file, `export const ${file[0] ?? "x"} = 1;\n`);
    }
    git(repo, ["add", "--all"]);
    git(repo, ["commit", "--quiet", "-m", "base"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  function scopeFor(env: Record<string, string | undefined>) {
    return resolveChangeScope({
      name: "cap-ratchet",
      repoRoot: repo,
      env,
      baselineFile: CAP_BASELINE_FILE,
    });
  }

  test("committed, staged, unstaged, renamed and new files are all changed", async () => {
    const base = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["update-ref", "refs/remotes/origin/main", base]);
    git(repo, ["switch", "--quiet", "-c", "feature"]);
    await put("a.ts", "export const a = 2;\n");
    git(repo, ["mv", "d.ts", "e.ts"]);
    git(repo, ["commit", "--quiet", "--all", "-m", "change"]);
    await put("b.ts", "export const b = 2;\n");
    await put("c.ts", "export const c = 1;\n");
    git(repo, ["add", "c.ts"]);
    await put("untracked.ts", "export const u = 1;\n");
    await put(".gitignore", "ignored.ts\n");
    await put("ignored.ts", "export const i = 1;\n");

    const scope = await scopeFor({});
    expect(scope.base).toBe(base);
    expect([...scope.groups].sort()).toEqual([
      ".gitignore",
      "a.ts",
      "b.ts",
      "c.ts",
      "d.ts",
      "e.ts",
      "untracked.ts",
    ]);
    expect([...(await trackedFiles(repo))]).toContain("untracked.ts");
    expect([...(await trackedFiles(repo))]).not.toContain("ignored.ts");
    expect(scope.baseBaseline).toBeUndefined();
  });

  test("CI_CHANGED_BASE names the base and its committed baseline is read", async () => {
    await put(
      CAP_BASELINE_FILE,
      serializeBaseline(CAP_SPEC, capValues(RECORDED)),
    );
    git(repo, ["add", CAP_BASELINE_FILE]);
    git(repo, ["commit", "--quiet", "-m", "baseline"]);
    const base = git(repo, ["rev-parse", "HEAD"]);
    await put("f.ts", "export const f = 2;\n");
    git(repo, ["commit", "--quiet", "--all", "-m", "change"]);

    const scope = await scopeFor({ CI_CHANGED_BASE: ` ${base} ` });
    expect(scope.base).toBe(base);
    expect([...scope.groups]).toEqual(["f.ts"]);
    expect(scope.baseBaseline?.values).toEqual(capValues(RECORDED));
  });

  test("an unresolvable base fails loudly instead of judging nothing", async () => {
    await expect(scopeFor({})).rejects.toThrow(
      /cannot resolve the change base: `git merge-base origin\/main HEAD` failed/u,
    );
    await expect(
      scopeFor({ CI_CHANGED_BASE: "0123456789abcdef0123456789abcdef01234567" }),
    ).rejects.toThrow(/cannot resolve the change base/u);
    const lines: string[] = [];
    await expect(
      runRatchet({
        spec: CAP_SPEC,
        baselinePath: path.join(repo, CAP_BASELINE_FILE),
        argv: [],
        measure: () => Promise.resolve(capValues({})),
        changeScope: () => scopeFor({}),
        log: (line) => lines.push(line),
      }),
    ).rejects.toThrow(/cannot resolve the change base/u);
    expect(lines).toEqual([]);
  });
});
