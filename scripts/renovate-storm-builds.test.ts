import jsonata from "jsonata";
import { expect, test } from "vitest";
import { z } from "zod";
import { loadRenovateConfig, root } from "./checks/deps/renovate-config.ts";

test("Paper release age uses the exact stable build's publication time", async () => {
  const { customDatasources } = z
    .object({
      customDatasources: z.object({
        "storm-paper": z.object({ transformTemplates: z.tuple([z.string()]) }),
      }),
    })
    .parse(await Bun.file(`${root}/renovate.json`).json());
  const [transform] = customDatasources["storm-paper"].transformTemplates;
  const time = "2026-12-12T21:58:22Z";
  const result: unknown = await jsonata(transform).evaluate([
    { id: 278, channel: "ALPHA", time: "2026-12-13T00:00:00Z" },
    { id: 277, channel: "STABLE", time },
  ]);
  expect(result).toEqual({
    releases: [{ version: "26.3-277", releaseTimestamp: time }],
  });
});

test("Renovate extracts the production Paper, Geyser and Floodgate build pins", async () => {
  const config = await loadRenovateConfig();
  const manifest = await Bun.file(
    `${root}/packages/the-storm/server/plugins.json`,
  ).text();
  const pins = z
    .object({
      paper: z.object({ version: z.string() }),
      plugins: z.array(z.object({ name: z.string(), version: z.string() })),
    })
    .parse(JSON.parse(manifest));
  const pluginVersion = (name: string) => {
    const plugin = pins.plugins.find((entry) => entry.name === name);
    if (plugin === undefined) throw new Error(`Missing plugin: ${name}`);
    return plugin.version;
  };
  for (const [name, expected] of [
    ["paper", pins.paper.version],
    ["geyser", pluginVersion("Geyser-Spigot")],
    ["floodgate", pluginVersion("floodgate")],
  ] as const) {
    const manager = config.customManagers.find(
      (entry) => entry.depNameTemplate === `the-storm/${name}`,
    );
    expect(manager).toBeDefined();
    if (manager?.matchStrings[0] === undefined)
      throw new Error(`Missing manager: ${name}`);
    const matches = [
      ...manifest.matchAll(new RegExp(manager.matchStrings[0], "g")),
    ];
    expect(matches).toHaveLength(1);
    expect(matches[0]?.groups?.["currentValue"]).toBe(expected);
    const lineManager = config.customManagers.find(
      (entry) => entry.depNameTemplate === `the-storm/${name}-line`,
    );
    expect(lineManager).toBeDefined();
    if (lineManager?.matchStrings[0] === undefined)
      throw new Error(`Missing line manager: ${name}`);
    const lineMatches = [
      ...manifest.matchAll(new RegExp(lineManager.matchStrings[0], "g")),
    ];
    expect(lineMatches).toHaveLength(1);
    const current = lineMatches[0]?.groups?.["currentValue"];
    if (current === undefined) throw new Error(`Missing line value: ${name}`);
    expect(expected.startsWith(current)).toBe(true);
  }
  const citizens = config.customManagers.find(
    (entry) => entry.depNameTemplate === "the-storm/citizens-build",
  );
  const version = pluginVersion("Citizens");
  if (citizens?.matchStrings[0] === undefined)
    throw new Error("Missing Citizens manager");
  const match = new RegExp(citizens.matchStrings[0]).exec(manifest);
  expect(match?.groups?.["currentValue"]).toBe(version.split("-b")[1]);
});
