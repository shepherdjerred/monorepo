import { expect, test } from "vitest";
import { runRegexMatcher } from "./regex-process.ts";

test("the packaged matcher answers cheap patterns and leaves runaway or invalid ones unknown", async () => {
  const requests = [
    { pattern: "(?<=Movie[ .])2160p", value: "Movie.2160P.WEB" },
    { pattern: "(?<!HD)TV", value: "HDTV" },
    { pattern: "^(a+)+$", value: `${"a".repeat(64)}!` },
    { pattern: "(", value: "invalid" },
  ];
  const result = await runRegexMatcher(["RegexOracle"], requests);
  expect(result.observations.map((item) => item.result)).toEqual([
    "match",
    "no_match",
    "unknown",
    "unknown",
  ]);
});
