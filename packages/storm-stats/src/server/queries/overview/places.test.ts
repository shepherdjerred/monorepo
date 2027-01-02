import { readdir } from "node:fs/promises";
import { expect, test } from "vitest";
import { ADVANCEMENT_TABS } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { opensTab } from "./places.ts";

const CATALOG = new URL(
  "../../../../../the-storm/plugin/modules/advancements/src/main/resources/datapacks/quiet-iron-pick/data/thestorm/advancement/",
  import.meta.url,
);

test("the openers are the catalog's advancements with no parent", async () => {
  const found = await readdir(CATALOG, { recursive: true });
  const files = found.filter((file) => file.endsWith(".json"));
  const parentless: string[] = [];
  for (const file of files) {
    const json: unknown = await Bun.file(new URL(file, CATALOG)).json();
    if (typeof json === "object" && json !== null && !("parent" in json))
      parentless.push(`thestorm:${file.replace(/\.json$/u, "")}`);
  }
  expect(parentless.toSorted()).toEqual(
    ADVANCEMENT_TABS.filter((tab) => opensTab(`thestorm:${tab}`))
      .filter((tab) => tab !== "vanilla")
      .map((tab) => `thestorm:${tab}`),
  );
  expect(opensTab("thestorm:d_spells/first")).toBe(false);
});
