import { normalizePullRequestRef } from "@shepherdjerred/agent-identity/pr-ownership-contract";
import { parseEntityLink } from "@shepherdjerred/ops-model/entity-refs.ts";
import { describe, expect, it } from "vitest";

// Agents stores and looks up pull requests with the first function; consoles
// read stored links with the second. Toolkit is where both are available.
describe("pull request spellings in agent-identity and ops-model", () => {
  it.each([
    ["12", "shepherdjerred/monorepo#12"],
    ["#12", "shepherdjerred/monorepo#12"],
    ["#012", "shepherdjerred/monorepo#12"],
    ["PR12", "shepherdjerred/monorepo#12"],
    ["pr#12", "shepherdjerred/monorepo#12"],
    ["Oven-sh/bun#12", "oven-sh/bun#12"],
    ["http://github.com/oven-sh/bun/pull/12/files", "oven-sh/bun#12"],
    ["", null],
    ["#0", null],
    ["9007199254740993", null],
    ["PR 12", null],
    ["AI-12", null],
    ["https://github.com/oven-sh/bun/issues/12", null],
    ["https://github.com/oven-sh/bun/pull/12x", null],
  ])("both read %j alike", (spelling, id) => {
    expect(normalizePullRequestRef(spelling)?.refId ?? null).toBe(id);
    expect(parseEntityLink("pr", spelling)?.id ?? null).toBe(id);
  });

  // Deliberate: without a kind beside it, `PR-12` reads as a Tracker issue in
  // toolkit and Agents, and `pullRequestRefCandidates` lists neither spelling.
  it.each(["PR-12", "PR #12"])("only a typed link reads %j", (spelling) => {
    expect(normalizePullRequestRef(spelling)).toBeNull();
    expect(parseEntityLink("pr", spelling)?.id).toBe(
      "shepherdjerred/monorepo#12",
    );
  });
});
