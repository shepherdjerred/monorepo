import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { runCliFileCheck } from "../lib/file-content-check.ts";
import {
  isTomlLintCandidate,
  runCli,
  validateTomlContent,
} from "./check-toml-lint.ts";

const VALID_TOML = '[package]\nname = "example"\nversion = "1.0.0"\n';

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "check-toml-lint-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("isTomlLintCandidate", () => {
  test("selects tracked TOML files outside sandbox/", () => {
    expect(isTomlLintCandidate(".mise.toml")).toBe(true);
    expect(isTomlLintCandidate("packages/app/Cargo.toml")).toBe(true);
    expect(isTomlLintCandidate("packages/app/CONFIG.TOML")).toBe(true);
    expect(isTomlLintCandidate("sandbox/experiment/config.toml")).toBe(false);
    expect(isTomlLintCandidate("packages/app/config.toml.tmpl")).toBe(false);
    expect(isTomlLintCandidate("packages/app/config.json")).toBe(false);
  });
});

describe("validateTomlContent", () => {
  test("accepts valid TOML and UTF-8 BOM", () => {
    expect(validateTomlContent(VALID_TOML)).toBeUndefined();
    expect(validateTomlContent(`\u{FEFF}${VALID_TOML}`)).toBeUndefined();
    expect(validateTomlContent("")).toBeUndefined();
  });

  test.each([
    ["duplicate key", "a = 1\na = 2\n"],
    ["unterminated string", 'a = "unclosed\n'],
    ["unclosed table header", "[section\nkey = 1\n"],
    ["unterminated array", "items = [1, 2,\n"],
  ])("rejects %s", (_label, content) => {
    expect(validateTomlContent(content)).toBeDefined();
  });
});

describe("runCli & negative fixtures", () => {
  test("passes valid files, reports failures, and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "valid.toml"), VALID_TOML);
    await Bun.write(path.join(scratch, "dup.toml"), "a = 1\na = 2\n");

    const logs: string[] = [];
    const errors: string[] = [];
    const io = {
      log: (line: string) => logs.push(line),
      error: (line: string) => errors.push(line),
    };

    expect(await runCli(["valid.toml"], scratch, io)).toBe(0);
    expect(logs).toEqual(["check-toml-lint: OK (1 files)"]);

    expect(await runCli(["valid.toml", "dup.toml"], scratch, io)).toBe(1);
    expect(errors.some((line) => line.includes("dup.toml"))).toBe(true);
    expect(errors.some((line) => line.includes("1 of 2 files"))).toBe(true);

    expect(await runCli([], scratch, io, ["valid.toml", "README.md"])).toBe(0);

    await expect(runCli([], scratch, io, ["README.md"])).rejects.toThrow(
      "discovery rules are broken",
    );
  });

  test("CLI exits non-zero on seeded TOML violations and zero on valid fixtures", async () => {
    const scriptPath = path.join(import.meta.dir, "check-toml-lint.ts");
    const validPath = path.join(scratch, "valid.toml");
    const dupKeyPath = path.join(scratch, "dup-key.toml");
    const badHeaderPath = path.join(scratch, "bad-header.toml");

    await Bun.write(validPath, VALID_TOML);
    await Bun.write(dupKeyPath, "name = 'a'\nname = 'b'\n");
    await Bun.write(badHeaderPath, "[broken\nkey = 1\n");

    const validResult = await runCliFileCheck(scriptPath, validPath);
    expect(validResult.exitCode).toBe(0);

    for (const fixture of [dupKeyPath, badHeaderPath]) {
      const result = await runCliFileCheck(scriptPath, fixture);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("FAIL");
    }
  });
});
