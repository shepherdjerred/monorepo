import { expect, test } from "vitest";
import {
  componentEntries,
  parseVersionCatalog,
} from "@shepherdjerred/version-catalog";
import rawCatalog from "@shepherdjerred/version-catalog/catalog.json";
import { publishSourceComponents } from "./upstream-source-publication.ts";

test("the shared archive producer acquires source components", async () => {
  const catalog = parseVersionCatalog(rawCatalog);
  let calls = 0;
  const acquire = async (selected: typeof catalog) => {
    calls += 1;
    expect(
      componentEntries(selected).map((entry) => [
        entry.artifactType,
        entry.name,
      ]),
    ).toEqual([["source", "adyanth/cloudflare-operator"]]);
    return [];
  };
  expect(await publishSourceComponents(catalog, acquire)).toEqual([]);
  expect(calls).toBe(1);
});
