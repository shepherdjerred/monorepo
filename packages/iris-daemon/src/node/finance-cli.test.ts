import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  defaultHostCliExecutor,
  validateHostCliRequest,
} from "#src/node/broker-executors.ts";
import { useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-finance-test-");

const request = (args: readonly string[]) => ({
  action: "host_cli" as const,
  sessionId: "home",
  idempotencyKey: "finance-1",
  tool: "finance" as const,
  args: [...args],
});

/** A stand-in for the deployed toolkit that prints how it was called. */
async function makeIrisHome(): Promise<string> {
  const irisHome = await makeTempDir();
  const toolkit = path.join(irisHome, "app", "toolkit");
  await mkdir(path.dirname(toolkit), { recursive: true });
  await writeFile(toolkit, '#!/bin/sh\nprintf "%s\\n" "$@"\n', "utf8");
  await chmod(toolkit, 0o755);
  return irisHome;
}

describe("finance host CLI", () => {
  it.each([
    ["summary", "--json"],
    ["accounts", "--json"],
    ["transactions", "--month", "2030-01", "--json"],
    ["cashflow", "--json"],
  ])("runs toolkit finance %s", async (...args) => {
    const irisHome = await makeIrisHome();
    const response = await defaultHostCliExecutor(request(args), irisHome, {
      irisHome,
    });
    expect(response).toMatchObject({ ok: true, exitCode: 0 });
    expect(response.stdout?.trim().split("\n")).toEqual(["finance", ...args]);
  });

  it.each([
    [],
    ["account", "balance", "a1", "5"],
    ["auth", "simplefin"],
    ["hints", "hints.txt"],
    ["import-docs"],
    ["providers"],
    ["status"],
    ["--json", "account", "merge", "a1", "a2"],
    ["Accounts"],
    ["accounts ", "--json"],
  ])("never starts the toolkit for finance %j", async (...args) => {
    const irisHome = await makeIrisHome();
    const response = await defaultHostCliExecutor(request(args), irisHome, {
      irisHome,
    });
    expect(response).toMatchObject({ ok: false, stdout: "" });
    expect(response.error).toContain("can only read Finance");
  });

  it("does not let Iris choose the server", async () => {
    const workspace = await makeTempDir();
    for (const flag of [
      ["--url", "https://other.example.test"],
      ["--url=https://other.example.test"],
    ]) {
      expect(
        await validateHostCliRequest(request(["accounts", ...flag]), workspace),
      ).toContain("--url is not permitted");
    }
  });
});
