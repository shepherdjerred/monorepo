import { describe, expect, test } from "vitest";
import {
  PHPSTAN_KEY,
  countPhpstanBaseline,
  countPhpstanFindings,
  isPhpstanBaseline,
} from "./quality-ratchet-phpstan.ts";
import { judgeRule, tightenCounts } from "./quality-ratchet.ts";

const FILE = "packages/forum/phpstan-baseline.neon";
const HEADER = "parameters:\n\tignoreErrors:\n";
const entry = (path: string, count: number | string) =>
  `\t\t-\n\t\t\trawMessage: 'Cannot call method get() on mixed.'\n\t\t\tidentifier: method.nonObject\n\t\t\tcount: ${String(count)}\n\t\t\tpath: ${path}\n`;
const baseline = (...entries: string[]) => `${HEADER}${entries.join("\n")}`;

describe("countPhpstanBaseline", () => {
  test("sums each file's findings under its repository path", () => {
    const text = baseline(
      entry("addon/A.php", 2),
      entry("addon/A.php", 3),
      entry("'test/b c.php'", 1),
    );
    expect([...countPhpstanBaseline(FILE, text)]).toEqual([
      ["packages/forum/addon/A.php", 5],
      ["packages/forum/test/b c.php", 1],
    ]);
  });

  test("reads the empty baseline PHPStan writes", () => {
    const text = "parameters:\n\tignoreErrors: []\n";
    expect(countPhpstanBaseline(FILE, text).size).toBe(0);
  });

  test.each([
    ["no count", baseline("\t\t-\n\t\t\tmessage: '#x#'\n\t\t\tpath: a.php\n")],
    ["no path", baseline("\t\t-\n\t\t\tmessage: '#x#'\n\t\t\tcount: 1\n")],
    ["a zero count", baseline(entry("a.php", 0))],
    ["an absolute path", baseline(entry("/work/a.php", 1))],
    ["a path glob", baseline(entry("addon/*", 1))],
    ["a bare pattern", `${HEADER}\t\t- '#mixed#'\n`],
    ["another parameter", `parameters:\n\tlevel: 0\n\tignoreErrors:\n`],
  ])("rejects %s", (_name, text) => {
    expect(() => countPhpstanBaseline(FILE, text)).toThrow(FILE);
  });
});

describe("the phpstan-baseline entry", () => {
  const allowed = { "packages/forum/addon/A.php": 2 };
  const judge = async (...entries: string[]) =>
    judgeRule(
      PHPSTAN_KEY,
      await countPhpstanFindings(["packages/forum/addon/A.php", FILE], () =>
        Promise.resolve(baseline(...entries)),
      ),
      allowed,
    );

  test("accepts today's findings", async () => {
    expect(await judge(entry("addon/A.php", 2))).toEqual([]);
  });

  test("fails a raised count, a new file and a stale allowance", async () => {
    expect(await judge(entry("addon/A.php", 3))).toEqual([
      "phpstan-baseline count increased in packages/forum/addon/A.php (3 > 2 allowed)",
    ]);
    expect(await judge(entry("addon/A.php", 2), entry("new.php", 1))).toEqual([
      "phpstan-baseline found in unallowed file: packages/forum/new.php (1 findings)",
    ]);
    expect(await judge(entry("addon/A.php", 1))).toEqual([
      "packages/forum/addon/A.php has 1 findings but 2 allowed — tighten to 1",
    ]);
  });

  test("tightens without raising", () => {
    const current = new Map([["packages/forum/addon/A.php", 5]]);
    expect(tightenCounts(allowed, current)).toEqual(allowed);
  });
});

test("isPhpstanBaseline matches the exact name in any package", () => {
  expect(isPhpstanBaseline(FILE)).toBe(true);
  expect(isPhpstanBaseline("packages/forum/phpstan.neon")).toBe(false);
  expect(isPhpstanBaseline("sandbox/a/phpstan-baseline.neon")).toBe(false);
});
