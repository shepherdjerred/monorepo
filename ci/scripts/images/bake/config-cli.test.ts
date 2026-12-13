import { expect, test } from "vitest";
import {
  renderBakeConfig,
  runBakeConfigCli,
  serializeBakeConfig,
} from "./config.ts";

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
