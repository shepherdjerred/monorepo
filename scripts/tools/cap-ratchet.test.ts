import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  buildCapValues,
  CAP_SPEC,
  capKeyGroup,
  capProbeConfig,
  measureCaps,
  parseDiagnostic,
  runProbe,
  type Diagnostic,
} from "./cap-ratchet.ts";
import { compareToBaseline, type RatchetValues } from "./value-ratchet.ts";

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
