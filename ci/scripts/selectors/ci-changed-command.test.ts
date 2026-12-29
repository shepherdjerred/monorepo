import { expect, test } from "vitest";
import { changedLaneExit } from "./ci-changed.ts";

const BASE_COMMIT = "b".repeat(40);
const push = { CI_CHANGED_BASE: BASE_COMMIT, CI_PIPELINE_EVENT: "push" };

test("Scout compares both root files at both revisions only on isolated main push edits", async () => {
  const reads: string[] = [];
  let paths = ["package.json"];
  const run = async (command: readonly string[]) => {
    if (command[1] === "diff") {
      const separator = command.includes("-z") ? "\0" : "\n";
      return { exitCode: 0, stdout: paths.join(separator) + separator };
    }
    if (command[1] !== "show") return { exitCode: 0, stdout: "" };
    const spec = command.at(-1) ?? "";
    reads.push(spec);
    const scripts = spec.startsWith("HEAD:")
      ? { "gates:submit": "bun scripts/gates.ts" }
      : {};
    return {
      exitCode: 0,
      stdout: spec.endsWith("turbo.json")
        ? '{"tasks":{}}'
        : JSON.stringify({ scripts }),
    };
  };
  for (const path of [
    "bun.lock",
    "packages/scout-for-lol/source.ts",
    "patches/pkg.patch",
  ]) {
    paths = ["package.json", path];
    expect(await changedLaneExit("site-scout", push, run)).toBe(0);
  }
  paths = ["package.json"];
  expect(
    await changedLaneExit(
      "site-scout",
      { ...push, CI_PIPELINE_EVENT: "manual" },
      run,
    ),
  ).toBe(0);
  expect(await changedLaneExit("playwright", push, run)).toBe(0);
  expect(reads).toEqual([]);
  expect(await changedLaneExit("site-scout", push, run)).toBe(78);
  expect(reads).toEqual([
    BASE_COMMIT + ":package.json",
    BASE_COMMIT + ":turbo.json",
    "HEAD:package.json",
    "HEAD:turbo.json",
  ]);
  paths = [];
  expect(await changedLaneExit("site-scout", push, run)).toBe(78);
});

test("unproven ancestry, failed diffs and unreadable configuration run the lane", async () => {
  for (const fail of ["merge-base", "diff", "show"]) {
    const commands: string[] = [];
    const result = await changedLaneExit(
      "site-scout",
      push,
      async (command) => {
        const action = command[1] ?? "";
        commands.push(action);
        return {
          exitCode: action === fail ? 1 : 0,
          stdout: action === "diff" ? "turbo.json\0" : "",
        };
      },
    );
    expect(commands).toContain(fail);
    expect(result).toBe(0);
  }
});

const images = async () => ({ exitCode: 0, stdout: "[]" });

test("a forced image build takes precedence over empty selection and keeps invalid settings fatal", async () => {
  const corpus = {
    ...push,
    CI_COMMIT_BRANCH: "main",
    CI_IO_FIXED_CORPUS: "true",
  };
  expect(await changedLaneExit("images", corpus, images)).toBe(0);
  await expect(
    changedLaneExit("images", { ...corpus, CI_COMMIT_BRANCH: "other" }, images),
  ).rejects.toThrow("main-only");
  expect(await changedLaneExit("images", {}, images)).toBe(0);
  expect(await changedLaneExit("images", push, images)).toBe(78);
  expect(
    await changedLaneExit("images", push, async () => ({
      exitCode: 0,
      stdout: '["hub"]',
    })),
  ).toBe(0);
});
