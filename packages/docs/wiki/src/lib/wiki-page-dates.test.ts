import { expect, test } from "vitest";
import { wikiPageDates } from "./wiki-page-dates.ts";

const path = "src/content/docs/explanation/agent-artifacts.md";

test("exact checkout dates respect Starlight frontmatter", () => {
  const date = new Date("2026-11-28T21:24:04.123Z");
  const lookup = wikiPageDates(JSON.stringify({ [path]: date.getTime() }));
  expect(lookup?.(path, undefined)).toEqual(date);
  expect(lookup?.(path, true)).toEqual(date);
  expect(lookup?.(path, false)).toBeUndefined();
  const override = new Date("2025-01-13");
  expect(lookup?.(path, override)).toBe(override);
});

test("only an unset date map can fall back to local Git history", () => {
  expect(wikiPageDates(undefined)).toBeUndefined();
  expect(() => wikiPageDates("{}")?.(path, undefined)).toThrow(path);
  for (const raw of [
    "",
    "[]",
    '{"bad":1}',
    ...[0, -1, 1.5, 9e15, "1"].map((value) =>
      JSON.stringify({ [path]: value }),
    ),
  ]) {
    expect(() => wikiPageDates(raw)).toThrow();
  }
});
