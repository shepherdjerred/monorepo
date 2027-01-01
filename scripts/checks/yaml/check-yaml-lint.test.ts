import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  checkRepository,
  checkYamlFiles,
  isYamlLintCandidate,
  validateYamlContent,
} from "./check-yaml-lint.ts";

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "yaml-lint-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("isYamlLintCandidate", () => {
  test("selects .yaml and .yml files outside sandbox/", () => {
    for (const candidate of [
      "lefthook.yml",
      ".github/workflows/ci.yml",
      "packages/homelab/src/cdk8s/config/homeassistant/configuration.yaml",
      "packages/the-storm/server/config/paper-global.yml",
    ]) {
      expect(isYamlLintCandidate(candidate)).toBe(true);
    }
  });

  test("excludes sandbox/, templates, examples, and non-YAML extensions", () => {
    for (const excluded of [
      "sandbox/scratch/broken.yaml",
      "packages/dotfiles/config.yaml.tmpl",
      "packages/app/config.yaml.example",
      "packages/app/data.json",
      "packages/app/README.md",
    ]) {
      expect(isYamlLintCandidate(excluded)).toBe(false);
    }
  });
});

describe("validateYamlContent", () => {
  test("accepts valid single-doc, multi-doc, custom tags, UTF-8 BOM, and empty files", () => {
    expect(validateYamlContent("name: ok\nversion: 1\n")).toBeUndefined();
    expect(
      validateYamlContent("---\nkind: ConfigMap\n---\nkind: Service\n"),
    ).toBeUndefined();
    expect(
      validateYamlContent("api_key: !secret sonarr_api_key\n"),
    ).toBeUndefined();
    expect(validateYamlContent("\u{FEFF}key: value\n")).toBeUndefined();
    expect(validateYamlContent("")).toBeUndefined();
  });

  test("rejects malformed YAML syntax negative fixtures", () => {
    expect(validateYamlContent("key: [unclosed\n")).toBeDefined();
    expect(validateYamlContent("a:\n  b: 1\n c: 2\n")).toBeDefined();
    expect(validateYamlContent('quoted: "unterminated\n')).toBeDefined();
  });

  test("rejects duplicate mapping keys (top-level and nested)", () => {
    const topLevel = validateYamlContent("a: 1\na: 2\n");
    expect(topLevel).toBeDefined();
    expect(topLevel).toContain("unique");

    const nested = validateYamlContent("outer:\n  dup: 1\n  dup: 2\n");
    expect(nested).toBeDefined();
    expect(nested).toContain("unique");
  });

  test("rejects tabs, trailing whitespace, CRLF, and missing final newline", () => {
    expect(validateYamlContent("a:\n\tb: 1\n")).toContain("tab");
    expect(validateYamlContent("a: 1   \n")).toContain("trailing whitespace");
    expect(validateYamlContent("a: 1\r\n")).toContain("CRLF");
    expect(validateYamlContent("a: 1")).toContain("final newline");
  });
});

describe("checkYamlFiles & checkRepository", () => {
  test("reports malformed and duplicate-key negative fixtures and passes valid ones", async () => {
    await Bun.write(path.join(scratch, "valid.yaml"), "ok: true\n");
    await Bun.write(
      path.join(scratch, "malformed.yaml"),
      "broken: [unclosed\n",
    );
    await Bun.write(path.join(scratch, "duplicate.yml"), "k: 1\nk: 2\n");

    const result = await checkYamlFiles(
      ["valid.yaml", "malformed.yaml", "duplicate.yml"],
      scratch,
    );
    expect(result.checked).toBe(3);
    expect(result.failures).toHaveLength(2);
    expect(result.failures[0]).toContain("duplicate.yml:");
    expect(result.failures[1]).toContain("malformed.yaml:");
  });

  test("checkRepository checks filtered tracked files and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "ok.yaml"), "name: test\n");
    const ok = await checkRepository(["ok.yaml", "README.md"], scratch);
    expect(ok).toEqual({ checked: 1, failures: [] });

    await expect(checkRepository(["README.md"], scratch)).rejects.toThrow(
      "discovery rules are broken",
    );
  });

  test("CLI exits non-zero on malformed and duplicate-key YAML fixtures and zero on valid YAML", async () => {
    const scriptPath = path.join(import.meta.dir, "check-yaml-lint.ts");
    const validPath = path.join(scratch, "valid.yaml");
    const malformedPath = path.join(scratch, "malformed.yaml");
    const duplicatePath = path.join(scratch, "duplicate.yml");
    await Bun.write(validPath, "name: ok\nitems:\n  - one\n");
    await Bun.write(malformedPath, "broken: [unclosed\n");
    await Bun.write(duplicatePath, "a: 1\na: 2\n");

    const okProc = Bun.spawn([process.execPath, scriptPath, validPath], {
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(await okProc.exited).toBe(0);

    const malformedProc = Bun.spawn(
      [process.execPath, scriptPath, malformedPath],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(await malformedProc.exited).toBe(1);
    expect(await new Response(malformedProc.stderr).text()).toContain("FAIL");

    const duplicateProc = Bun.spawn(
      [process.execPath, scriptPath, duplicatePath],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(await duplicateProc.exited).toBe(1);
    expect(await new Response(duplicateProc.stderr).text()).toContain("unique");
  });
});
