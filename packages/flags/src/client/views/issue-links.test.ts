import { expect, test } from "vitest";
import { FlagsPolish } from "@shepherdjerred/flags/client/polish.tsx";

const { splitIssueRefs } = FlagsPolish;

test("splits plain text without issue references into one text segment", () => {
  expect(splitIssueRefs("Enables the new rollout path.")).toEqual([
    { kind: "text", offset: 0, value: "Enables the new rollout path." },
  ]);
  expect(splitIssueRefs("")).toEqual([]);
});

test("turns inline AI-* and SJ-* keys into canonical Tracker issue links", () => {
  expect(
    splitIssueRefs("Track under AI-269 and SJ-42 before production promotion."),
  ).toEqual([
    { kind: "text", offset: 0, value: "Track under " },
    {
      kind: "issue",
      offset: 12,
      key: "AI-269",
      href: "https://tracker.tailnet-1a49.ts.net/issues/AI-269",
    },
    { kind: "text", offset: 18, value: " and " },
    {
      kind: "issue",
      offset: 23,
      key: "SJ-42",
      href: "https://tracker.tailnet-1a49.ts.net/issues/SJ-42",
    },
    { kind: "text", offset: 28, value: " before production promotion." },
  ]);
});

test("handles parenthesized references and ignores non-Tracker prefixes", () => {
  expect(
    splitIssueRefs("Cancel queued pipelines (AI-823); ignore XY-12."),
  ).toEqual([
    { kind: "text", offset: 0, value: "Cancel queued pipelines (" },
    {
      kind: "issue",
      offset: 25,
      key: "AI-823",
      href: "https://tracker.tailnet-1a49.ts.net/issues/AI-823",
    },
    { kind: "text", offset: 31, value: "); ignore XY-12." },
  ]);
});
