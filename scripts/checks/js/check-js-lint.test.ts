import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { runCliFileCheck } from "../lib/file-content-check.ts";
import {
  checkJsFiles,
  checkRepository,
  isJsLintCandidate,
  parseOxlintOutput,
  runCli,
} from "./check-js-lint.ts";

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "js-lint-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("isJsLintCandidate", () => {
  test("selects .js, .mjs, and .cjs files outside sandbox/ and vendor trees", () => {
    for (const candidate of [
      "packages/oxlint-config/bin/oxlint-run.mjs",
      "packages/glitter/public/link-layout.js",
      "packages/app/config.cjs",
    ]) {
      expect(isJsLintCandidate(candidate)).toBe(true);
    }
  });

  test("excludes sandbox/, vendor trees, generated/, and non-JS extensions", () => {
    for (const excluded of [
      "sandbox/scratch/broken.js",
      "packages/discord-video-stream/index.js",
      "packages/dotfiles/dot_agents/skills/security-audit/validate-findings.cjs",
      "packages/app/generated/client.js",
      "packages/app/index.ts",
      "packages/app/styles.css",
    ]) {
      expect(isJsLintCandidate(excluded)).toBe(false);
    }
  });
});

describe("checkJsFiles & checkRepository", () => {
  test("passes valid JS, MJS, and CJS files", async () => {
    await Bun.write(
      path.join(scratch, "valid.mjs"),
      "export function add(a, b) {\n  return a + b;\n}\n",
    );
    await Bun.write(
      path.join(scratch, "valid.cjs"),
      "module.exports = { ok: true };\n",
    );

    const result = await checkJsFiles(["valid.mjs", "valid.cjs"], scratch);
    expect(result).toEqual({ checked: 2, failures: [] });
  });

  test("rejects seeded invalid JS negative fixtures (unused var, debugger, syntax error)", async () => {
    await Bun.write(
      path.join(scratch, "unused.js"),
      "const unusedValue = 42;\nexport const used = 1;\n",
    );
    await Bun.write(
      path.join(scratch, "debugger.mjs"),
      "export function run() {\n  debugger;\n}\n",
    );
    await Bun.write(
      path.join(scratch, "syntax.js"),
      "export function broken( {\n",
    );

    const result = await checkJsFiles(
      ["unused.js", "debugger.mjs", "syntax.js"],
      scratch,
    );
    expect(result.checked).toBe(3);
    expect(result.failures.length).toBeGreaterThanOrEqual(3);
    expect(
      result.failures.some((item) => item.includes("no-unused-vars")),
    ).toBe(true);
    expect(result.failures.some((item) => item.includes("no-debugger"))).toBe(
      true,
    );
    expect(result.failures.some((item) => item.includes("syntax.js"))).toBe(
      true,
    );
  });

  test("checkRepository filters tracked files and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "ok.mjs"), "export const ok = true;\n");
    const ok = await checkRepository(["ok.mjs", "README.md"], scratch);
    expect(ok).toEqual({ checked: 1, failures: [] });

    await expect(checkRepository(["README.md"], scratch)).rejects.toThrow(
      "discovery rules are broken",
    );
  });

  test("checkJsFiles handles empty input and parseOxlintOutput handles edge cases", async () => {
    expect(await checkJsFiles([], scratch)).toEqual({
      checked: 0,
      failures: [],
    });

    expect(parseOxlintOutput("", "", 0, 2)).toEqual({
      checked: 2,
      failures: [],
    });
    expect(parseOxlintOutput("", "boom", 2, 1)).toEqual({
      checked: 1,
      failures: ["oxlint exited 2: boom"],
    });
    expect(parseOxlintOutput("", "", 2, 1)).toEqual({
      checked: 1,
      failures: ["oxlint exited 2: no output"],
    });
    expect(
      parseOxlintOutput(JSON.stringify({ diagnostics: [] }), "fatal", 1, 1),
    ).toEqual({
      checked: 1,
      failures: ["oxlint exited 1: fatal"],
    });
    expect(
      parseOxlintOutput(
        JSON.stringify({
          diagnostics: [
            {
              message: "parse error",
              severity: "error",
              filename: "broken.js",
            },
          ],
        }),
        "",
        1,
        1,
      ),
    ).toEqual({
      checked: 1,
      failures: ["broken.js [oxlint] parse error"],
    });
  });

  test("runCli reports pass and fail exit codes", async () => {
    await Bun.write(path.join(scratch, "ok.mjs"), "export const ok = 1;\n");
    await Bun.write(path.join(scratch, "bad.js"), "const unused = 1;\n");

    const logs: string[] = [];
    const errors: string[] = [];
    const io = {
      log: (line: string) => logs.push(line),
      error: (line: string) => errors.push(line),
    };

    expect(await runCli(["ok.mjs"], scratch, io)).toBe(0);
    expect(logs).toEqual(["check-js-lint: OK (1 files)"]);

    expect(await runCli(["bad.js"], scratch, io)).toBe(1);
    expect(errors.some((line) => line.includes("no-unused-vars"))).toBe(true);
    expect(errors.some((line) => line.includes("check-js-lint: FAIL"))).toBe(
      true,
    );
  });

  test("CLI exits non-zero on seeded invalid JS and zero on valid JS", async () => {
    const scriptPath = path.join(import.meta.dir, "check-js-lint.ts");
    const validPath = path.join(scratch, "valid.mjs");
    const invalidPath = path.join(scratch, "invalid.js");
    await Bun.write(validPath, "export const value = 1;\n");
    await Bun.write(invalidPath, "const neverUsed = 123;\n");

    const okResult = await runCliFileCheck(scriptPath, validPath);
    expect(okResult.exitCode).toBe(0);

    const badResult = await runCliFileCheck(scriptPath, invalidPath);
    expect(badResult.exitCode).toBe(1);
    expect(badResult.stderr).toContain("no-unused-vars");
  });
});
