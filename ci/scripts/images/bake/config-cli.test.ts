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
