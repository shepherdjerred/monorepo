import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { checkShellFormat, formatTargets } from "./shfmt.ts";
import { isFishIndentTarget, isShfmtTarget } from "./shell-files.ts";

const FORMATTED_SHELL = "#!/bin/sh\nif true; then\n  echo hi\nfi\n";
const UNFORMATTED_SHELL = "#!/bin/sh\nif true; then\n      echo hi\nfi\n";
const FORMATTED_FISH = "if true\n    echo hi\nend\n";
const UNFORMATTED_FISH = "if true\necho hi\nend\n";
const INVALID_SYNTAX_FISH = "if true\n    echo hi\n";

let scratch: string;
beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "shfmt-"));
});
afterEach(async () => {
  await rm(scratch, { recursive: true });
});

async function file(name: string, content: string): Promise<string> {
  const filePath = path.join(scratch, name);
  await Bun.write(filePath, content);
  return filePath;
}

describe("selection", () => {
  test("takes scripts by name, shebang and startup file name", () => {
    expect(isShfmtTarget("ci/scripts/toolchain.sh")).toBe(true);
    expect(isShfmtTarget("packages/x/bin/tool", "#!/usr/bin/env bash")).toBe(
      true,
    );
    expect(isShfmtTarget("packages/dotfiles/dot_zshenv")).toBe(true);
    expect(isShfmtTarget("packages/x/bin/tool", "#!/usr/bin/env bun")).toBe(
      false,
    );
    expect(isShfmtTarget("sandbox/x/run.sh")).toBe(false);
    expect(
      isShfmtTarget("packages/dotfiles/dot_agents/skills/a/b/run.sh"),
    ).toBe(false);
    expect(isShfmtTarget("packages/dotfiles/run_after_sync.sh.tmpl")).toBe(
      false,
    );
  });

  test("takes fish files by name and shebang, but not templates", () => {
    expect(isFishIndentTarget("packages/x/config.fish")).toBe(true);
    expect(
      isFishIndentTarget("packages/x/bin/tool", "#!/usr/bin/env fish"),
    ).toBe(true);
    expect(isFishIndentTarget("packages/x/config.fish.tmpl")).toBe(false);
    expect(isFishIndentTarget("sandbox/x/config.fish")).toBe(false);
  });

  test("separates zsh startup files and leaves empty files out", async () => {
    const zsh = await file("dot_zshenv", "export A=1\n");
    const empty = await file("dot_profile", "");

    expect(await formatTargets([zsh, empty])).toEqual({
      shell: [],
      zsh: [zsh],
      fish: [],
    });
  });
});

describe("checkShellFormat", () => {
  test("passes formatted files", async () => {
    const tracked = [
      await file("a.sh", FORMATTED_SHELL),
      await file("a.fish", FORMATTED_FISH),
    ];

    await expect(checkShellFormat(tracked)).resolves.toBeUndefined();
  });

  test("fails on an unformatted script", async () => {
    const tracked = [
      await file("bad.sh", UNFORMATTED_SHELL),
      await file("a.fish", FORMATTED_FISH),
    ];

    await expect(checkShellFormat(tracked)).rejects.toThrow("bad.sh");
  });

  test("fails on an unformatted script only its shebang marks", async () => {
    const tracked = [
      await file("bare-tool", UNFORMATTED_SHELL),
      await file("a.fish", FORMATTED_FISH),
    ];

    await expect(checkShellFormat(tracked)).rejects.toThrow("bare-tool");
  });

  test("fails on an unformatted fish file", async () => {
    const tracked = [
      await file("a.sh", FORMATTED_SHELL),
      await file("bad.fish", UNFORMATTED_FISH),
    ];

    await expect(checkShellFormat(tracked)).rejects.toThrow("bad.fish");
  });

  test("fails on a fish file with a syntax error via fish --no-execute", async () => {
    const tracked = [
      await file("a.sh", FORMATTED_SHELL),
      await file("broken.fish", INVALID_SYNTAX_FISH),
    ];

    await expect(checkShellFormat(tracked)).rejects.toThrow("broken.fish");
  });

  test("fails when a formatter is not installed", async () => {
    const tracked = [
      await file("a.sh", FORMATTED_SHELL),
      await file("a.fish", FORMATTED_FISH),
    ];
    const searchPath = Bun.env["PATH"];
    Bun.env["PATH"] = scratch;
    try {
      await expect(checkShellFormat(tracked)).rejects.toThrow(/shfmt/u);
    } finally {
      Bun.env["PATH"] = searchPath;
    }
  });

  test("fails when discovery finds nothing", async () => {
    await expect(checkShellFormat(["README.md"])).rejects.toThrow(
      "discovery rules are broken",
    );
  });
});
