import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fakeRun, resetFakeRun, run as runFake } from "../lib/fake-run.ts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { checkShellScripts, trackedShellScripts } from "./shellcheck.ts";
import {
  isShellcheckCandidate,
  isShellcheckNamed,
  isShellcheckShebang,
  isShellcheckShebangCandidate,
} from "./shell-files.ts";

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "shellcheck-"));
  resetFakeRun();
});
afterEach(async () => {
  await rm(scratch, { recursive: true });
});

async function script(name: string, content: string): Promise<string> {
  const file = path.join(scratch, name);
  await Bun.write(file, content);
  return file;
}

describe("isShellcheckShebang", () => {
  test("accepts the POSIX shells", () => {
    for (const line of [
      "#!/bin/sh",
      "#!/bin/bash",
      "#!/usr/bin/env bash",
      "#!/usr/bin/env -S bash -e",
      "#!/bin/dash",
    ]) {
      expect(isShellcheckShebang(line)).toBe(true);
    }
  });

  test("rejects zsh, fish and other interpreters", () => {
    for (const line of [
      "#!/bin/zsh",
      "#!/usr/bin/env fish",
      "#!/usr/bin/env bun",
      "#!/usr/bin/env python3",
      "# not a shebang bash",
      "",
    ]) {
      expect(isShellcheckShebang(line)).toBe(false);
    }
  });
});

describe("isShellcheckNamed", () => {
  test("selects *.sh and the agent wrappers outside excluded trees", () => {
    expect(isShellcheckNamed("ci/scripts/toolchain.sh")).toBe(true);
    expect(
      isShellcheckNamed(
        "packages/dotfiles/dot_local/share/agent-bin/executable_codex",
      ),
    ).toBe(true);
    expect(isShellcheckNamed("packages/x/archive/old.sh")).toBe(false);
    expect(isShellcheckNamed("packages/x/README.md")).toBe(false);
  });
});

test("isShellcheckCandidate excludes vendored and generated shell surfaces", () => {
  expect(isShellcheckCandidate("packages/a/run.sh")).toBe(true);
  expect(isShellcheckCandidate("packages/a/wasm-src/build.sh")).toBe(false);
  expect(isShellcheckCandidate("sandbox/archive/run.sh")).toBe(false);
  expect(isShellcheckCandidate("ios/Pods/tool.sh")).toBe(false);
  expect(isShellcheckCandidate("crate/target/tool.sh")).toBe(false);
});

describe("isShellcheckShebangCandidate", () => {
  test("selects extensionless files outside sandbox and vendored trees", () => {
    expect(isShellcheckShebangCandidate("packages/x/bin/tool")).toBe(true);
    expect(isShellcheckShebangCandidate("sandbox/x/bin/tool")).toBe(false);
    expect(isShellcheckShebangCandidate("packages/x/archive/tool")).toBe(false);
    expect(isShellcheckShebangCandidate("packages/x/run.sh")).toBe(false);
  });
});

describe("trackedShellScripts", () => {
  test("merges name matches with shebang matches, sorted and de-duplicated", async () => {
    const posix = await script("zeta-tool", "#!/usr/bin/env bash\necho hi\n");
    const fish = await script("fish-tool", "#!/usr/bin/env fish\necho hi\n");
    const empty = await script("empty-tool", "");
    const named = await script("named.sh", "#!/bin/sh\n");
    fakeRun.trackedFiles = [named, posix, fish, empty, "README.md"];

    expect(await trackedShellScripts(undefined, { run: runFake })).toEqual(
      [named, posix].toSorted(),
    );
  });
});

describe("checkShellScripts", () => {
  test("runs shellcheck at every severity over the discovered scripts", async () => {
    const named = await script("named.sh", "#!/bin/sh\n");
    fakeRun.trackedFiles = [named];

    await checkShellScripts({ run: runFake });

    expect(fakeRun.commands).toEqual([["shellcheck", named]]);
  });

  test("fails when discovery finds no shell scripts", async () => {
    fakeRun.trackedFiles = ["README.md"];

    await expect(checkShellScripts({ run: runFake })).rejects.toThrow(
      "discovery rules are broken",
    );
    expect(fakeRun.commands).toEqual([]);
  });
});
