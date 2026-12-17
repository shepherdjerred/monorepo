import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  compareToBaseline,
  findIncreases,
  judgedGroups,
  mergeJudged,
  parseBaseline,
  parseRatchetFlags,
  refusedIncreases,
  serializeBaseline,
  type Baseline,
  type RatchetSpec,
  type RatchetValues,
} from "./value-ratchet.ts";
import { runRatchet } from "./ratchet-run.ts";

const SPEC: RatchetSpec = {
  name: "demo-ratchet",
  rules: ["complexity", "max-lines"],
  targets: new Map([
    ["complexity", 15],
    ["max-lines", 400],
  ]),
  groupOf: (key) => key.replace(/~\d+$/u, "").split("#")[0] ?? key,
};

function values(
  entries: Record<string, Record<string, number>>,
): RatchetValues {
  return new Map(
    Object.entries(entries).map(([rule, record]) => [
      rule,
      new Map(Object.entries(record)),
    ]),
  );
}

function baseline(entries: Record<string, Record<string, number>>): Baseline {
  return { targets: new Map(SPEC.targets), values: values(entries) };
}

const ALLOWED = {
  complexity: { "a.ts#one": 20, "a.ts#two": 17 },
  "max-lines": { "a.ts": 450 },
};

describe("compareToBaseline", () => {
  test("an unchanged measurement passes", () => {
    expect(compareToBaseline(SPEC, baseline(ALLOWED), values(ALLOWED))).toEqual(
      [],
    );
  });

  test("a new offender fails", () => {
    const current = values({
      ...ALLOWED,
      complexity: { ...ALLOWED.complexity, "b.ts#three": 16 },
    });
    expect(compareToBaseline(SPEC, baseline(ALLOWED), current)).toEqual([
      "FAIL complexity new offender b.ts#three: 16 > target 15",
    ]);
  });

  test("a grown offender fails", () => {
    const current = values({ ...ALLOWED, "max-lines": { "a.ts": 451 } });
    expect(compareToBaseline(SPEC, baseline(ALLOWED), current)).toEqual([
      "FAIL max-lines a.ts grew: 451 > 450 allowed",
    ]);
  });

  test("an improved offender fails until the baseline is tightened", () => {
    const current = values({ ...ALLOWED, "max-lines": { "a.ts": 420 } });
    expect(compareToBaseline(SPEC, baseline(ALLOWED), current)).toEqual([
      "FAIL max-lines a.ts improved to 420 (baseline 450); run `bun run demo-ratchet --update`",
    ]);
  });

  test("a stale entry fails", () => {
    const current = values({ ...ALLOWED, "max-lines": {} });
    expect(compareToBaseline(SPEC, baseline(ALLOWED), current)).toEqual([
      "FAIL max-lines a.ts is no longer reported (baseline 450); run `bun run demo-ratchet --update`",
    ]);
  });

  test("changed targets fail", () => {
    const stale: Baseline = {
      targets: new Map([
        ["complexity", 20],
        ["max-lines", 400],
      ]),
      values: values(ALLOWED),
    };
    expect(compareToBaseline(SPEC, stale, values(ALLOWED))).toEqual([
      "FAIL complexity target is 15 but the baseline was recorded at 20; regenerate it with `bun run demo-ratchet --update --allow-increase`",
    ]);
  });

  test("a section for a rule the spec no longer has fails", () => {
    const extra = baseline({ ...ALLOWED, retired: { "a.ts": 1 } });
    expect(compareToBaseline(SPEC, extra, values(ALLOWED))).toEqual([
      "FAIL retired is not a rule of demo-ratchet; run `bun run demo-ratchet --update`",
    ]);
  });
});

describe("findIncreases", () => {
  test("a rename in the same file is not an increase", () => {
    const renamed = values({
      ...ALLOWED,
      complexity: { "a.ts#renamed": 20, "a.ts#two": 17 },
    });
    expect(findIncreases(SPEC, baseline(ALLOWED), renamed)).toEqual([]);
  });

  test("one function shrinking while another passes the old maximum is an increase", () => {
    const shifted = values({
      ...ALLOWED,
      complexity: { "a.ts#one": 16, "a.ts#two": 21 },
    });
    expect(findIncreases(SPEC, baseline(ALLOWED), shifted)).toEqual([
      {
        rule: "complexity",
        group: "a.ts",
        current: [21, 16],
        allowed: [20, 17],
      },
    ]);
  });

  test("a new offender in a new file is an increase", () => {
    const added = values({
      ...ALLOWED,
      "max-lines": { "a.ts": 450, "b.ts": 401 },
    });
    expect(findIncreases(SPEC, baseline(ALLOWED), added)).toEqual([
      { rule: "max-lines", group: "b.ts", current: [401], allowed: [] },
    ]);
  });

  test("an extra offender in the same file is an increase", () => {
    const added = values({
      ...ALLOWED,
      complexity: { ...ALLOWED.complexity, "a.ts#three": 16 },
    });
    expect(findIncreases(SPEC, baseline(ALLOWED), added)).toHaveLength(1);
  });
});

describe("flags", () => {
  test("--allow-increase covers every rule; =rule covers one", () => {
    const all = parseRatchetFlags(SPEC, ["--update", "--allow-increase"]);
    expect(all.allowIncrease("complexity")).toBe(true);
    const one = parseRatchetFlags(SPEC, [
      "--update",
      "--allow-increase=max-lines",
    ]);
    expect(one.allowIncrease("max-lines")).toBe(true);
    expect(one.allowIncrease("complexity")).toBe(false);
  });

  test("refusedIncreases keeps only rules without an allowance", () => {
    const grown = values({
      complexity: { "a.ts#one": 21, "a.ts#two": 17 },
      "max-lines": { "a.ts": 451 },
    });
    const flags = parseRatchetFlags(SPEC, [
      "--update",
      "--allow-increase=max-lines",
    ]);
    expect(
      refusedIncreases(SPEC, baseline(ALLOWED), grown, flags).map(
        (increase) => increase.rule,
      ),
    ).toEqual(["complexity"]);
  });

  test("unknown arguments and an allowance without --update throw", () => {
    expect(() => parseRatchetFlags(SPEC, ["--updat"])).toThrow(/unknown/u);
    expect(() =>
      parseRatchetFlags(SPEC, ["--allow-increase=nope", "--update"]),
    ).toThrow(/unknown/u);
    expect(() => parseRatchetFlags(SPEC, ["--allow-increase"])).toThrow(
      /requires --update/u,
    );
  });
});

describe("change scope", () => {
  test("--all parses and needs no --update", () => {
    expect(parseRatchetFlags(SPEC, ["--all"]).all).toBe(true);
    expect(parseRatchetFlags(SPEC, []).all).toBe(false);
  });

  test("a base that predates the baseline judges only the changed groups", () => {
    const scope = {
      base: "b",
      groups: new Set(["a.ts"]),
      baseBaseline: undefined,
    };
    expect(judgedGroups(SPEC, scope, baseline(ALLOWED))).toEqual(
      new Set(["a.ts"]),
    );
  });

  test("groups whose baseline entries the change edits are judged too", () => {
    const scope = {
      base: "b",
      groups: new Set(["a.ts"]),
      baseBaseline: baseline({ ...ALLOWED, "max-lines": { "c.ts": 401 } }),
    };
    expect(
      judgedGroups(
        SPEC,
        scope,
        baseline({ ...ALLOWED, "max-lines": { "c.ts": 409 } }),
      ),
    ).toEqual(new Set(["a.ts", "c.ts"]));
  });

  test("a change to the targets judges every group", () => {
    const scope = {
      base: "b",
      groups: new Set(["a.ts"]),
      baseBaseline: {
        targets: new Map([
          ["complexity", 20],
          ["max-lines", 400],
        ]),
        values: values(ALLOWED),
      },
    };
    expect(judgedGroups(SPEC, scope, baseline(ALLOWED))).toBeUndefined();
  });

  test("mergeJudged replaces only the judged groups", () => {
    const merged = mergeJudged(
      SPEC,
      values({ complexity: { "a.ts#one": 20, "b.ts#x": 30 }, "max-lines": {} }),
      values({
        complexity: { "a.ts#one": 16, "b.ts#x": 99 },
        "max-lines": { "a.ts": 401 },
      }),
      new Set(["a.ts"]),
    );
    expect(merged).toEqual(
      values({
        complexity: { "b.ts#x": 30, "a.ts#one": 16 },
        "max-lines": { "a.ts": 401 },
      }),
    );
  });
});

describe("baseline file", () => {
  test("serializes in code-unit key order and round-trips a constructor key", () => {
    const current = values({
      complexity: { "b.ts#constructor": 16, "B.ts#z": 18, "a.ts#y": 17 },
      "max-lines": {},
    });
    const text = serializeBaseline(SPEC, current);
    expect(text).toBe(
      `${JSON.stringify(
        {
          targets: { complexity: 15, "max-lines": 400 },
          complexity: { "B.ts#z": 18, "a.ts#y": 17, "b.ts#constructor": 16 },
          "max-lines": {},
        },
        null,
        2,
      )}\n`,
    );
    const parsed = parseBaseline(JSON.parse(text));
    expect(parsed.values.get("complexity")?.get("b.ts#constructor")).toBe(16);
    expect(compareToBaseline(SPEC, parsed, current)).toEqual([]);
  });
});

describe("runRatchet", () => {
  let directory = "";
  let baselinePath = "";

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "value-ratchet-"));
    baselinePath = path.join(directory, "baseline.json");
    await writeFile(baselinePath, serializeBaseline(SPEC, values(ALLOWED)));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function invoke(
    argv: string[],
    current: Record<string, Record<string, number>>,
  ): Promise<{ code: number; output: string[] }> {
    const output: string[] = [];
    // Whole-tree runs: the diff-scoped mode is covered in cap-ratchet.test.ts.
    const code = await runRatchet({
      spec: SPEC,
      baselinePath,
      argv: [...argv, "--all"],
      measure: () => Promise.resolve(values(current)),
      changeScope: () =>
        Promise.reject(new Error("--all must not resolve a change scope")),
      log: (line) => output.push(line),
    });
    return { code, output };
  }

  async function exitCode(
    argv: string[],
    current: Record<string, Record<string, number>>,
  ): Promise<number> {
    const { code } = await invoke(argv, current);
    return code;
  }

  test("check fails on growth and tells the author nothing may grow", async () => {
    const result = await invoke([], {
      ...ALLOWED,
      "max-lines": { "a.ts": 451 },
    });
    expect(result.code).toBe(1);
    expect(result.output.at(-1)).toContain("--update --allow-increase");
  });

  test("a rename fails the check but --update records it", async () => {
    const renamed = {
      ...ALLOWED,
      complexity: { "a.ts#renamed": 20, "a.ts#two": 17 },
    };
    const check = await invoke([], renamed);
    expect(check.code).toBe(1);
    expect(check.output.at(-1)).toContain("Nothing got worse");
    expect(await exitCode(["--update"], renamed)).toBe(0);
    expect(await exitCode([], renamed)).toBe(0);
  });

  test("--update refuses an increase and leaves the baseline untouched", async () => {
    const before = await readFile(baselinePath, "utf8");
    const result = await invoke(["--update"], {
      ...ALLOWED,
      "max-lines": { "a.ts": 451 },
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "REFUSED max-lines a.ts: [451] exceeds allowed [450]",
    );
    expect(await readFile(baselinePath, "utf8")).toBe(before);
  });

  test("--update --allow-increase writes the increase", async () => {
    const grown = { ...ALLOWED, "max-lines": { "a.ts": 451 } };
    expect(await exitCode(["--update", "--allow-increase"], grown)).toBe(0);
    expect(await exitCode([], grown)).toBe(0);
  });

  test("--update tightens a stale entry", async () => {
    const fixed = { ...ALLOWED, "max-lines": {} };
    expect(await exitCode([], fixed)).toBe(1);
    expect(await exitCode(["--update"], fixed)).toBe(0);
    const written = parseBaseline(
      JSON.parse(await readFile(baselinePath, "utf8")),
    );
    expect(written.values.get("max-lines")?.size).toBe(0);
  });
});
