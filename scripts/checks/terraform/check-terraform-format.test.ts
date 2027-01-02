import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { runCliFileCheck } from "../lib/file-content-check.ts";
import {
  checkTerraformFiles,
  isTerraformFormatCandidate,
  runCli,
} from "./check-terraform-format.ts";

const FORMATTED_TF = 'variable "name" {\n  type = string\n}\n';
const UNFORMATTED_TF = 'variable "name" {\ntype=string\n}\n';
const INVALID_TF = 'variable "name" {\n  type =\n';

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "check-terraform-format-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("isTerraformFormatCandidate", () => {
  test("selects tracked Terraform/HCL files except lockfiles and sandbox/", () => {
    expect(
      isTerraformFormatCandidate(
        "packages/terraform-provider-asuswrt/examples/provider/provider.tf",
      ),
    ).toBe(true);
    expect(isTerraformFormatCandidate("infra/vars.tfvars")).toBe(true);
    expect(isTerraformFormatCandidate("infra/config.hcl")).toBe(true);
    expect(
      isTerraformFormatCandidate(
        "packages/homelab/src/tofu/cloudflare/.terraform.lock.hcl",
      ),
    ).toBe(false);
    expect(isTerraformFormatCandidate("sandbox/test/main.tf")).toBe(false);
    expect(isTerraformFormatCandidate("packages/app/main.go")).toBe(false);
  });
});

describe("checkTerraformFiles, runCli & negative fixtures", () => {
  test("passes formatted files, catches unformatted and invalid files, and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "good.tf"), FORMATTED_TF);
    await Bun.write(path.join(scratch, "bad.tf"), UNFORMATTED_TF);
    await Bun.write(path.join(scratch, "broken.tf"), INVALID_TF);

    expect(await checkTerraformFiles(["good.tf"], scratch)).toEqual({
      checked: 1,
      failures: [],
    });

    const badResult = await checkTerraformFiles(
      ["good.tf", "bad.tf", "broken.tf"],
      scratch,
    );
    expect(badResult.checked).toBe(3);
    expect(badResult.failures).toHaveLength(2);
    expect(badResult.failures[0]).toContain("bad.tf");
    expect(badResult.failures[1]).toContain("broken.tf");

    const logs: string[] = [];
    const errors: string[] = [];
    const io = {
      log: (line: string) => logs.push(line),
      error: (line: string) => errors.push(line),
    };

    expect(await runCli(["good.tf"], scratch, io)).toBe(0);
    expect(logs).toEqual(["check-terraform-format: OK (1 files)"]);

    expect(await runCli(["good.tf", "bad.tf"], scratch, io)).toBe(1);
    expect(errors.some((line) => line.includes("bad.tf"))).toBe(true);
    expect(errors.some((line) => line.includes("1 of 2 files"))).toBe(true);

    expect(await runCli([], scratch, io, ["good.tf", "README.md"])).toBe(0);

    await expect(runCli([], scratch, io, ["README.md"])).rejects.toThrow(
      "discovery rules are broken",
    );
  });

  test("CLI exits non-zero on seeded Terraform violations and zero on valid fixtures", async () => {
    const scriptPath = path.join(import.meta.dir, "check-terraform-format.ts");
    const validPath = path.join(scratch, "valid.tf");
    const unformattedPath = path.join(scratch, "unformatted.tf");
    const invalidPath = path.join(scratch, "invalid.tf");

    await Bun.write(validPath, FORMATTED_TF);
    await Bun.write(unformattedPath, UNFORMATTED_TF);
    await Bun.write(invalidPath, INVALID_TF);

    const validResult = await runCliFileCheck(scriptPath, validPath);
    expect(validResult.exitCode).toBe(0);

    for (const fixture of [unformattedPath, invalidPath]) {
      const result = await runCliFileCheck(scriptPath, fixture);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("FAIL");
    }
  });
});
