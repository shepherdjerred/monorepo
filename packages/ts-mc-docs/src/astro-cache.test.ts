import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { invalidateStaleAstroDataStore } from "./astro-cache.mjs";

const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makePackage(
  configText: string,
): Promise<{ root: string; config: string; dataStore: string }> {
  const root = await mkdtemp(path.join(tmpdir(), "ts-mc-docs-cache-"));
  temps.push(root);
  const config = path.join(root, "astro.config.ts");
  const astroDir = path.join(root, "node_modules", ".astro");
  await mkdir(astroDir, { recursive: true });
  const dataStore = path.join(astroDir, "data-store.json");
  await Bun.write(config, configText);
  await Bun.write(dataStore, '{"cached":true}');
  return { root, config, dataStore };
}

describe("invalidateStaleAstroDataStore", () => {
  test("clears data-store.json when config changes and keeps it when unchanged", async () => {
    const { root, config, dataStore } = await makePackage(
      "export default { a: 1 };\n",
    );

    expect(invalidateStaleAstroDataStore(root, config)).toBe(true);
    expect(await Bun.file(dataStore).exists()).toBe(false);

    await Bun.write(dataStore, '{"fresh":true}');
    expect(invalidateStaleAstroDataStore(root, config)).toBe(false);
    expect(await Bun.file(dataStore).exists()).toBe(true);

    await Bun.write(config, "export default { a: 2 };\n");
    expect(invalidateStaleAstroDataStore(root, config)).toBe(true);
    expect(await Bun.file(dataStore).exists()).toBe(false);
  });
});
