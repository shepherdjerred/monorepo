import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fakeRun, resetFakeRun } from "../lib/fake-run.ts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { checkGoFormatting, isGoFormatCandidate } from "./golangci-fmt.ts";

vi.mock("../lib/run.ts", () => import("../lib/fake-run.ts"));

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "golangci-fmt-"));
  resetFakeRun();
});
afterEach(async () => {
  await rm(scratch, { recursive: true });
});

async function goFile(name: string): Promise<string> {
  const file = path.join(scratch, name);
  await Bun.write(file, "package main\n");
  return file;
}

describe("isGoFormatCandidate", () => {
  test("includes Go files in modules and in trees with no go.mod", () => {
    expect(
      isGoFormatCandidate("packages/homelab/images/velero-plugin/stream.go"),
    ).toBe(true);
    expect(
      isGoFormatCandidate(
        "packages/dotfiles/dot_agents/skills/terraform-provider-development/assets/main.go",
      ),
    ).toBe(true);
  });

  test("ignores sandbox and non-Go files", () => {
    expect(isGoFormatCandidate("sandbox/practice/go-wiki/src/wiki.go")).toBe(
      false,
    );
    expect(isGoFormatCandidate("packages/errors-go/go.mod")).toBe(false);
  });
});

describe("checkGoFormatting", () => {
  test("diffs every tracked Go file outside sandbox", async () => {
    const main = await goFile("a/main.go");
    const util = await goFile("b/util.go");
    fakeRun.trackedFiles = [
      main,
      "sandbox/x/y.go",
      util,
      path.join(scratch, "gone.go"),
    ];

    await checkGoFormatting();

    expect(fakeRun.commands).toEqual([
      ["golangci-lint", "fmt", "--diff", main, util],
    ]);
  });

  test("fails when discovery finds no Go files", async () => {
    fakeRun.trackedFiles = ["sandbox/x/y.go"];

    await expect(checkGoFormatting()).rejects.toThrow("pattern is broken");
    expect(fakeRun.commands).toEqual([]);
  });
});
