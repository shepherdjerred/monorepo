import { describe, expect, test } from "vitest";

import {
  checkInlineShellBlocks,
  extractGitHubWorkflowBlocks,
  extractInlineShellBlocks,
  extractLefthookBlocks,
  extractWoodpeckerBlocks,
  isInlineShellConfigFile,
} from "./shellcheck-inline.ts";

describe("isInlineShellConfigFile", () => {
  test("matches GitHub workflows, Woodpecker pipelines, and lefthook.yml", () => {
    expect(isInlineShellConfigFile("lefthook.yml")).toBe(true);
    expect(isInlineShellConfigFile(".github/workflows/npm-publish.yml")).toBe(
      true,
    );
    expect(isInlineShellConfigFile(".woodpecker.yml")).toBe(true);
    expect(isInlineShellConfigFile(".woodpecker/ci.yaml")).toBe(true);
    expect(isInlineShellConfigFile("packages/a/config.yml")).toBe(false);
  });
});

describe("extractors", () => {
  test("extracts GitHub workflow bash/sh steps and skips non-POSIX shells", () => {
    const yaml = `
jobs:
  build:
    steps:
      - name: Check
        shell: bash
        env:
          FOO: bar
        run: echo "$FOO"
      - name: Windows
        shell: pwsh
        run: Write-Host "hi"
`;
    const blocks = extractGitHubWorkflowBlocks(
      ".github/workflows/ci.yml",
      yaml,
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      sourceFile: ".github/workflows/ci.yml",
      label: "build / Check",
      shell: "bash",
      envVars: ["FOO"],
    });
  });

  test("extracts Woodpecker pipeline commands", () => {
    const yaml = `
steps:
  - name: lint
    commands:
      - set -eu
      - echo "ok"
`;
    const blocks = extractWoodpeckerBlocks(".woodpecker.yml", yaml);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      sourceFile: ".woodpecker.yml",
      label: "lint",
      shell: "sh",
    });
  });

  test("extracts lefthook nested jobs and normalizes placeholders", () => {
    const yaml = `
pre-commit:
  jobs:
    - name: staged
      group:
        jobs:
          - name: check
            skip:
              - run: test -n "$CI"
            run: bun check.ts {staged_files} {1}
`;
    const blocks = extractLefthookBlocks("lefthook.yml", yaml);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.script).toBe('bun check.ts "$@" "$1"');
    expect(blocks[1]?.label).toBe("pre-commit/staged/check[skip-1]");
  });
});

describe("checkInlineShellBlocks (live shellcheck + negative fixtures)", () => {
  test("passes valid inline shell blocks", async () => {
    const blocks = extractInlineShellBlocks(
      ".github/workflows/ok.yml",
      `
jobs:
  ok:
    steps:
      - name: Greet
        shell: bash
        env:
          TARGET: world
        run: |
          set -euo pipefail
          echo "hello \${TARGET}"
`,
    );
    const result = await checkInlineShellBlocks(blocks);
    expect(result.checkedBlocks).toBe(1);
    expect(result.failures).toEqual([]);
  });

  test("negative fixture: fails on unquoted variable in GitHub Actions run block", async () => {
    const blocks = extractInlineShellBlocks(
      ".github/workflows/bad.yml",
      `
jobs:
  bad:
    steps:
      - name: Unquoted
        shell: bash
        run: |
          msg="hello world"
          echo $msg
`,
    );
    const result = await checkInlineShellBlocks(blocks);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures[0]).toContain(
      ".github/workflows/bad.yml [bad / Unquoted]",
    );
    expect(result.failures[0]).toContain("SC2086");
  });

  test("negative fixture: fails on syntax error in Woodpecker commands block", async () => {
    const blocks = extractInlineShellBlocks(
      ".woodpecker.yml",
      `
steps:
  - name: broken
    commands:
      - if [ -n "$FOO" ]; then echo hi
`,
    );
    const result = await checkInlineShellBlocks(blocks);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures[0]).toContain(".woodpecker.yml [broken]");
  });

  test("negative fixture: fails on unquoted variable in lefthook.yml run block", async () => {
    const blocks = extractInlineShellBlocks(
      "lefthook.yml",
      `
pre-commit:
  jobs:
    - name: bad-hook
      run: |
        x="a b"
        rm -f $x
`,
    );
    const result = await checkInlineShellBlocks(blocks);
    expect(result.failures.length).toBeGreaterThan(0);
    expect(result.failures[0]).toContain("lefthook.yml [pre-commit/bad-hook]");
    expect(result.failures[0]).toContain("SC2086");
  });
});
