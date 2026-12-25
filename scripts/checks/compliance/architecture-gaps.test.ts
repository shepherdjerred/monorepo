import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  changeBaseReader,
  collectArchitectureGapErrors,
} from "./architecture-gaps.ts";

const FILE = "packages/a/architecture-gaps.json";
const RULE = "packages/architecture/src/layer-gaps.ts";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "architecture-gaps-"));
});

afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});

const gaps = (unassignedModules: string[], openLayers: string[] = []) =>
  JSON.stringify({ version: 1, unassignedModules, openLayers });

async function errors(
  now: string | undefined,
  base: Record<string, string>,
): Promise<string[]> {
  if (now !== undefined) await Bun.write(`${root}/${FILE}`, now);
  return await collectArchitectureGapErrors(
    root,
    ["packages/a"],
    async () => async (file) => base[file],
  );
}

test("an unchanged or shorter list passes", async () => {
  const base = { [RULE]: "", [FILE]: gaps(["src/a.ts", "src/b.ts"], ["lib"]) };

  expect(await errors(base[FILE], base)).toEqual([]);
  expect(await errors(gaps(["src/b.ts"]), base)).toEqual([]);
});

test("an added module and an added layer each fail", async () => {
  const found = await errors(gaps(["src/a.ts", "src/b.ts"], ["lib"]), {
    [RULE]: "",
    [FILE]: gaps(["src/a.ts"]),
  });

  expect(found).toEqual([
    expect.stringContaining(`${FILE}: src/b.ts is new since the change base`),
    expect.stringContaining(`${FILE}: layer "lib" is new since the change`),
  ]);
});

test("a workspace without a list cannot start one", async () => {
  const found = await errors(gaps(["src/a.ts"]), { [RULE]: "" });

  expect(found).toHaveLength(1);
});

test("the change that introduces the rule records the first lists", async () => {
  expect(await errors(gaps(["src/a.ts"]), {})).toEqual([]);
});

test("no list needs no change base", async () => {
  expect(
    await collectArchitectureGapErrors(root, ["packages/a"], () =>
      Promise.reject(new Error("must not be read")),
    ),
  ).toEqual([]);
});

test("the base reader reads the committed text and reports absence", async () => {
  await Bun.write(`${root}/${FILE}`, gaps(["src/a.ts"]));
  await Bun.$`git init -q && git add . && git -c user.name=t -c user.email=t@t commit -qm base && git update-ref refs/remotes/origin/main HEAD`
    .cwd(root)
    .quiet();
  await Bun.write(`${root}/${FILE}`, gaps(["src/a.ts", "src/b.ts"]));
  const previous = Bun.env["CI_CHANGED_BASE"];
  delete Bun.env["CI_CHANGED_BASE"];
  try {
    const read = await changeBaseReader(root);

    expect(await read(FILE)).toBe(gaps(["src/a.ts"]));
    expect(await read(RULE)).toBeUndefined();
  } finally {
    if (previous !== undefined) Bun.env["CI_CHANGED_BASE"] = previous;
  }
});
