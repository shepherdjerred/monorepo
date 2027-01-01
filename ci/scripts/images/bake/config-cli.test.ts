import path from "node:path";
import { expect, test } from "vitest";
import {
  DEFAULT_BAKE_PATH,
  renderBakeConfig,
  runBakeConfigCli,
  serializeBakeConfig,
} from "./config.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const OXFMT_BIN = path.join(REPO_ROOT, "node_modules/.bin/oxfmt");

function formatWithOxfmt(content: string): string {
  const result = Bun.spawnSync(
    [OXFMT_BIN, "--stdin-filepath", DEFAULT_BAKE_PATH],
    {
      cwd: REPO_ROOT,
      stdin: Buffer.from(content),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  if (result.exitCode !== 0) {
    throw new Error(`oxfmt failed: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

test("Bake config CLI writes the canonical generated config", async () => {
  const writes: string[] = [];
  await runBakeConfigCli(
    ["--write"],
    {},
    {
      exists: async () => false,
      read: async () => null,
      write: async (contents) => writes.push(contents),
      stdout: async () => null,
    },
  );
  expect(writes).toEqual([serializeBakeConfig(renderBakeConfig())]);
});

test("Bake config CLI checks generated config and reports stale files", async () => {
  const canonical = renderBakeConfig();
  await runBakeConfigCli(
    ["--check"],
    {},
    {
      exists: async () => true,
      read: async () => canonical,
      write: async () => null,
      stdout: async () => null,
    },
  );

  await expect(
    runBakeConfigCli(
      ["--check"],
      {},
      {
        exists: async () => false,
        read: async () => canonical,
        write: async () => null,
        stdout: async () => null,
      },
    ),
  ).rejects.toThrow("docker-bake.json is stale");
  await expect(
    runBakeConfigCli(
      ["--check"],
      {},
      {
        exists: async () => true,
        read: async () => ({ stale: true }),
        write: async () => null,
        stdout: async () => null,
      },
    ),
  ).rejects.toThrow("docker-bake.json is stale");
});

test("Bake config CLI writes environment-specific JSON to stdout", async () => {
  const output: string[] = [];
  const env = { PUSH_IMAGES: "true", GIT_SHA: "commit" };
  await runBakeConfigCli(["--stdout"], env, {
    exists: async () => false,
    read: async () => null,
    write: async () => null,
    stdout: async (contents) => output.push(contents),
  });
  expect(output).toEqual([serializeBakeConfig(renderBakeConfig(env))]);
});

test("Bake config CLI rejects malformed arguments and unknown modes", async () => {
  const io = {
    exists: async () => false,
    read: async () => null,
    write: async () => null,
    stdout: async () => null,
  };
  await expect(runBakeConfigCli(["--write", "extra"], {}, io)).rejects.toThrow(
    "Expected exactly one Bake config mode",
  );
  await expect(runBakeConfigCli(["--unknown"], {}, io)).rejects.toThrow(
    "Expected --write, --check, or --stdout",
  );
  await expect(runBakeConfigCli([], {}, io)).rejects.toThrow(
    "Expected --write, --check, or --stdout",
  );
});

test("serializeBakeConfig emits oxfmt-clean JSON matching docker-bake.json", async () => {
  const defaultOutput = serializeBakeConfig(renderBakeConfig());
  expect(defaultOutput).toBe(formatWithOxfmt(defaultOutput));
  expect(defaultOutput).toBe(
    await Bun.file(path.join(REPO_ROOT, DEFAULT_BAKE_PATH)).text(),
  );

  const releaseOutput = serializeBakeConfig(
    renderBakeConfig({
      PUSH_IMAGES: "true",
      PUSH_CACHE: "true",
      GIT_SHA: "0123456789abcdef0123456789abcdef01234567",
      CANDIDATE_ID: "20270101-abc123",
      CADDYFILE_SMOKE_PATH: "/tmp/caddyfile",
      CONTRACT_HASH: "deadbeef",
    }),
  );
  expect(releaseOutput).toBe(formatWithOxfmt(releaseOutput));
});
