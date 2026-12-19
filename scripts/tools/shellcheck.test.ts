import { describe, expect, test } from "vitest";

import { isShellcheckCandidate } from "../misc/migration-core.ts";
import { isShellcheckNamed, isShellcheckShebang } from "./shellcheck.ts";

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
