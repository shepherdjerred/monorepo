import path from "node:path";
import { expect, test } from "vitest";
import { EVENT_TITLES } from "@shepherdjerred/storm-stats/shared/next/events-titles.ts";
import { EVENT_CONTENT } from "./content.ts";
import { forumBlocks, projectEvents } from "./project.ts";

const SOURCE = path.join(
  import.meta.dirname,
  "../../../../../the-storm/server/owned/plugins/TheStorm/seasonal.yml",
);

// After editing seasonal.yml, from the package: `bun
// src/server/next/events/project.ts`, then `bunx oxfmt` on content.json.
test("the committed event content matches seasonal.yml", async () => {
  const events = projectEvents(Bun.YAML.parse(await Bun.file(SOURCE).text()));
  expect(events).toHaveLength(12);
  expect(EVENT_CONTENT).toEqual(events);
  expect(EVENT_TITLES).toEqual(
    new Map(events.map(({ slug, title }) => [slug, title])),
  );
});

test("forum copy becomes paragraphs and lists", () => {
  const body = `Runs [B]soon[/B].

[IMG]https://example.com/a.png[/IMG]
[LIST]
[*][B]One[/B]: [URL='https://example.com']here[/URL]
[/LIST]`;
  expect(forumBlocks(body)).toEqual([
    { type: "text", text: "Runs soon." },
    { type: "list", items: ["One: here"] },
  ]);
  expect(() => forumBlocks("[SIZE=4]Big[/SIZE]")).toThrow("Unknown forum tag");
});
