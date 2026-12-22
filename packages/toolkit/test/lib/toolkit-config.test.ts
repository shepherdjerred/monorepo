import { afterEach, describe, expect, test } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  defaultToolkitConfigPath,
  loadToolkitConfig,
} from "#lib/toolkit-config.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function configFile(contents: string | null): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "toolkit-config-"));
  directories.push(directory);
  const file = path.join(directory, "config.toml");
  if (contents !== null) {
    await writeFile(file, contents);
  }
  return file;
}

describe("toolkit config", () => {
  test("defaults resolve homelab service endpoints", async () => {
    const config = await loadToolkitConfig({
      environment: {},
      configPath: await configFile(null),
    });
    await expect(config.value("opsDashboardUrl")).resolves.toBe(
      "https://hub.tailnet-1a49.ts.net",
    );
    await expect(config.value("trackerUrl")).resolves.toBe(
      "https://tracker.tailnet-1a49.ts.net",
    );
    await expect(config.value("artifactsUrl")).resolves.toBe(
      "https://artifacts.tailnet-1a49.ts.net",
    );
    await expect(config.value("flagsUrl")).resolves.toBe(
      "https://flags.tailnet-1a49.ts.net",
    );
    await expect(config.value("trackerActorName")).resolves.toBe("jerred");
  });

  test("the config file overrides defaults", async () => {
    const config = await loadToolkitConfig({
      environment: {},
      configPath: await configFile(
        '[tracker]\nurl = "http://localhost:4319"\n[tracker.actor]\nname = "alice"\n',
      ),
    });
    await expect(config.get("trackerUrl")).resolves.toEqual({
      value: "http://localhost:4319",
      source: "file",
    });
    await expect(config.value("trackerActorName")).resolves.toBe("alice");
  });

  test("an explicit env value overrides a config file value", async () => {
    const config = await loadToolkitConfig({
      environment: { TRACKER_ACTOR_NAME: "bob" },
      configPath: await configFile('[tracker.actor]\nname = "alice"\n'),
    });
    await expect(config.get("trackerActorName")).resolves.toEqual({
      value: "bob",
      source: "env",
    });
  });

  test("invalid values throw instead of falling back", async () => {
    const config = await loadToolkitConfig({
      environment: {
        OPS_DASHBOARD_URL: "not a url",
      },
      configPath: await configFile(null),
    });
    await expect(config.get("opsDashboardUrl")).rejects.toThrow();
  });

  test("an unparseable config file throws", async () => {
    await expect(
      loadToolkitConfig({
        environment: {},
        configPath: await configFile("enabled = = true"),
      }),
    ).rejects.toThrow(/failed to parse/);
  });

  test("lives under ~/.toolkit", () => {
    expect(defaultToolkitConfigPath("/home/test")).toBe(
      path.join("/home/test", ".toolkit", "config.toml"),
    );
  });
});
