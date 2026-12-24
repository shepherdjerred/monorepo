import { beforeEach, expect, test, vi } from "vitest";

import { fakeRun, resetFakeRun } from "../lib/fake-run.ts";
import { checkRuff, RUFF_VERSION, ruffCommands } from "./ruff-check.ts";

vi.mock("../lib/run.ts", () => import("../lib/fake-run.ts"));

beforeEach(resetFakeRun);

test("ruff is pinned for deterministic repository checks", () => {
  expect(RUFF_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});

test("the Python gate lints and checks formatting with the pinned ruff", () => {
  expect(ruffCommands(["bin/tool"])).toEqual([
    ["uvx", `ruff@${RUFF_VERSION}`, "check", ".", "bin/tool"],
    ["uvx", `ruff@${RUFF_VERSION}`, "format", "--check", ".", "bin/tool"],
  ]);
});

test("the gate runs over the discovered scripts", async () => {
  fakeRun.trackedFiles = ["README.md"];
  await checkRuff();
  expect(fakeRun.commands).toEqual(ruffCommands([]));
});

test("the root ruff config selects the self-expiring suppression rules", async () => {
  const config = await Bun.file(`${import.meta.dir}/../../ruff.toml`).text();
  // RUF100 is part of the RUF family; PGH003/PGH004 reject blanket suppressions.
  expect(config).toMatch(/"RUF"/);
  expect(config).toMatch(/"PGH003"/);
  expect(config).toMatch(/"PGH004"/);
});

test("every nested ruff config extends the root and only changes the line length", async () => {
  const root = `${import.meta.dir}/../..`;
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-z", "--", "*ruff.toml", "*pyproject.toml"],
    { cwd: root, windowsHide: true },
  );
  const nested = new TextDecoder()
    .decode(listed.stdout)
    .split("\0")
    .filter(
      (path) =>
        path !== "" && path !== "ruff.toml" && !path.startsWith("sandbox/"),
    );
  const configs: string[] = [];
  for (const path of nested) {
    const text = await Bun.file(`${root}/${path}`).text();
    if (path.endsWith("ruff.toml") || /^\[tool\.ruff[\].]/m.test(text)) {
      configs.push(path);
      expect(text, `${path} must extend the root ruff.toml`).toMatch(
        /^extend\s*=/m,
      );
      expect(text, `${path} must not replace the lint selection`).not.toMatch(
        /^(select|ignore|extend-select|per-file-ignores)\s*=|^\[(tool\.ruff\.)?lint/m,
      );
    }
  }
  expect(configs).toContain("packages/the-storm/tools/learning/pyproject.toml");
});
