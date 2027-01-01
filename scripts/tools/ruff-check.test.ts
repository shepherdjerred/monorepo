import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { beforeEach, expect, test, vi } from "vitest";

import { fakeRun, resetFakeRun } from "../lib/fake-run.ts";
import { checkRuff, RUFF_VERSION, ruffCommands } from "./ruff-check.ts";

vi.mock("../lib/run.ts", () => import("../lib/fake-run.ts"));

const REPO_ROOT = nodePath.resolve(import.meta.dir, "../..");
const RUFF_CONFIG = nodePath.join(REPO_ROOT, "ruff.toml");

beforeEach(resetFakeRun);

test("ruff is pinned for deterministic repository checks", () => {
  expect(RUFF_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});

test("the Python gate lints and checks formatting with the pinned ruff", () => {
  expect(ruffCommands(["bin/tool"])).toEqual([
    ["ruff", "check", ".", "bin/tool"],
    ["ruff", "format", "--check", ".", "bin/tool"],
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

test("negative fixture: ruff check rejects unused imports, eval, shell=True, and blanket suppressions", async () => {
  const scratch = await mkdtemp(nodePath.join(tmpdir(), "ruff-negative-lint-"));
  try {
    const badFile = nodePath.join(scratch, "bad.py");
    const blanketNoqa = ["#", "noqa"].join(" ");
    await Bun.write(
      badFile,
      [
        "import os",
        "import subprocess",
        "",
        "def run_unsafe(cmd: str) -> object:",
        `    x = 1  ${blanketNoqa}`,
        "    subprocess.run(cmd, shell=True, check=False)",
        "    return eval(cmd)",
        "",
      ].join("\n"),
    );
    const result = Bun.spawnSync(
      ["ruff", "check", "--config", RUFF_CONFIG, "--no-cache", badFile],
      { cwd: REPO_ROOT, windowsHide: true },
    );
    const output = new TextDecoder().decode(result.stdout);
    expect(result.exitCode).not.toBe(0);
    expect(output).toContain("F401");
    expect(output).toContain("PGH004");
    expect(output).toContain("S602");
    expect(output).toContain("S307");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("negative fixture: ruff format --check rejects unformatted Python and accepts formatted Python", async () => {
  const scratch = await mkdtemp(nodePath.join(tmpdir(), "ruff-negative-fmt-"));
  try {
    const unformatted = nodePath.join(scratch, "unformatted.py");
    await Bun.write(
      unformatted,
      "def add(a:int,b:int)->int:\n    return a+b\n",
    );
    const bad = Bun.spawnSync(
      [
        "ruff",
        "format",
        "--check",
        "--config",
        RUFF_CONFIG,
        "--no-cache",
        unformatted,
      ],
      { cwd: REPO_ROOT, windowsHide: true },
    );
    expect(bad.exitCode).not.toBe(0);

    const formatted = nodePath.join(scratch, "formatted.py");
    await Bun.write(
      formatted,
      "def add(a: int, b: int) -> int:\n    return a + b\n",
    );
    const goodCheck = Bun.spawnSync(
      ["ruff", "check", "--config", RUFF_CONFIG, "--no-cache", formatted],
      { cwd: REPO_ROOT, windowsHide: true },
    );
    const goodFmt = Bun.spawnSync(
      [
        "ruff",
        "format",
        "--check",
        "--config",
        RUFF_CONFIG,
        "--no-cache",
        formatted,
      ],
      { cwd: REPO_ROOT, windowsHide: true },
    );
    expect(goodCheck.exitCode).toBe(0);
    expect(goodFmt.exitCode).toBe(0);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
