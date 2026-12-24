import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { fakeRun, resetFakeRun } from "../lib/fake-run.ts";
import { PYRIGHT_VERSION } from "../misc/migration-core.ts";
import { checkPythonTypes } from "./pyright-check.ts";

vi.mock("../lib/run.ts", () => import("../lib/fake-run.ts"));

beforeEach(resetFakeRun);

const PYRIGHT = ["bunx", "--bun", `pyright@${PYRIGHT_VERSION}`];

test("a second pyright run names the scripts with no extension", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "pyright-check-"));
  try {
    const script = path.join(scratch, "tool");
    await Bun.write(script, "#!/usr/bin/env python3\n");
    fakeRun.trackedFiles = [script, "README.md"];
    await checkPythonTypes();
    expect(fakeRun.commands.slice(-2)).toEqual([PYRIGHT, [...PYRIGHT, script]]);
  } finally {
    await rm(scratch, { recursive: true });
  }
});

test("pyright runs once when there are none, not over the tree again", async () => {
  fakeRun.trackedFiles = ["README.md"];
  await checkPythonTypes();
  expect(fakeRun.commands.filter(([name]) => name === "bunx")).toEqual([
    PYRIGHT,
  ]);
});

const RenovateSchema = z.object({
  customManagers: z.array(
    z.object({
      description: z.string(),
      matchStrings: z.array(z.string()),
    }),
  ),
});

test("Pyright is pinned for deterministic repository checks", () => {
  expect(PYRIGHT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});

test("Renovate matches TypeScript version annotations", async () => {
  const renovate = RenovateSchema.parse(
    await Bun.file(`${import.meta.dir}/../../renovate.json`).json(),
  );
  const manager = renovate.customManagers.find((candidate) =>
    candidate.description.startsWith("Hinted version pins"),
  );
  if (manager === undefined) {
    throw new Error("Hinted version pin Renovate manager is missing");
  }
  const expression = manager.matchStrings[0];
  if (expression === undefined) {
    throw new Error("Hinted version pin matcher is missing");
  }
  const example = `// renovate: datasource=npm depName=pyright\nexport const PYRIGHT_VERSION = "${PYRIGHT_VERSION}";`;
  const match = new RegExp(expression).exec(example);
  expect(match?.groups?.["datasource"]).toBe("npm");
  expect(match?.groups?.["depName"]).toBe("pyright");
  expect(match?.groups?.["currentValue"]).toBe(PYRIGHT_VERSION);
});
