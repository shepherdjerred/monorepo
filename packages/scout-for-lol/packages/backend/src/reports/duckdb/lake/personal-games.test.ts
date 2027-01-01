import path from "node:path";
import { describe, expect, test } from "vitest";

/**
 * Who may open the store of games people saved for themselves.
 *
 * The store holds many people's games, and only their owner may see them. The
 * value that opens it is made from the viewer's own list, so making one is the
 * permission; this pins which modules do. Passing on a value someone else made
 * is free, and is a type import.
 *
 * Adding a module here is the review point: say in the PR how it knows that
 * the list is the viewer's own.
 */
const MAKERS: readonly string[] = [];

const SRC = path.resolve(import.meta.dirname, "../../..");
const VALUE_IMPORT =
  /(?:\b(?:import|export) (?!type )[^;"']*|\bimport\()["'][^"']*\/personal-games\.ts["']/u;

async function sourcesMatching(pattern: RegExp): Promise<string[]> {
  const found: string[] = [];
  for await (const relative of new Bun.Glob("**/*.ts").scan({ cwd: SRC })) {
    const name = relative.replaceAll("\\", "/");
    if (name.endsWith(".test.ts")) continue;
    const text = await Bun.file(path.join(SRC, relative)).text();
    if (pattern.test(text)) found.push(name);
  }
  return found.toSorted();
}

describe("a person's saved games", () => {
  test("are opened only by the listed modules", async () => {
    expect(await sourcesMatching(VALUE_IMPORT)).toEqual(MAKERS);
  });

  test("would notice a new module, and not a passed-on value", () => {
    const from = 'from "#src/reports/duckdb/lake/personal-games.ts";';
    expect(VALUE_IMPORT.test(`import { ownPersonalGames } ${from}`)).toBe(true);
    expect(VALUE_IMPORT.test(`export { ownPersonalGames } ${from}`)).toBe(true);
    expect(VALUE_IMPORT.test(`import {\n  a,\n  type B,\n} ${from}`)).toBe(
      true,
    );
    expect(VALUE_IMPORT.test(`import type { PersonalGames } ${from}`)).toBe(
      false,
    );
    expect(
      VALUE_IMPORT.test(
        `import { a } from "./b.ts";\nimport type { PersonalGames } ${from}`,
      ),
    ).toBe(false);
  });

  test("can be made in one place only", async () => {
    expect(
      await sourcesMatching(/PersonalGamesSchema|"PersonalGames"/u),
    ).toEqual(["reports/duckdb/lake/personal-games.ts"]);
  });

  test("never have their erased list chosen by a page", async () => {
    expect(await sourcesMatching(/\bpersonalGamesReaderForTest\b/u)).toEqual([
      "reports/duckdb/lake/personal-files.ts",
    ]);
  });

  test("have their files read in one place only", async () => {
    expect(await sourcesMatching(/\bpersonalLakeDir\b/u)).toEqual([
      "report-lake/personal/personal-lake.ts",
      "report-lake/personal/personal-store-job.ts",
      "reports/duckdb/lake/personal-files.ts",
    ]);
    expect(await sourcesMatching(/\bwithPersonalGames\b/u)).toEqual([
      "reports/duckdb/lake/personal-files.ts",
      "reports/duckdb/lake/personal-union.ts",
    ]);
  });
});
