import { expect, test } from "vitest";
import {
  isAllowlistedBotLogin,
  isAutoRebaseEligibleReason,
} from "./merge-bot-rebase-policy.ts";
import { verifyMergePolicy } from "./merge-policy.ts";

const config = {
  default_branch: "main",
  allow_auto_merge: false,
  allow_squash_merge: true,
};
const source = {
  ruleset_id: 1,
  ruleset_source_type: "Repository",
  ruleset_source: "shepherdjerred/monorepo",
};
const pull = {
  ...source,
  type: "pull_request",
  parameters: { allowed_merge_methods: ["squash"] },
};
const checks = {
  ...source,
  type: "required_status_checks",
  parameters: {
    required_status_checks: [
      { context: "ci/code-review" },
      { context: "ci/merge-conflict" },
    ],
  },
};
const checksWithPrCi = {
  ...source,
  type: "required_status_checks",
  parameters: {
    required_status_checks: [
      { context: "ci/code-review" },
      { context: "ci/woodpecker/pr/ci-complete" },
      { context: "ci/merge-conflict" },
    ],
  },
};
const update = { ...source, type: "update", ruleset_id: 2 };
const writer = {
  id: 2,
  target: "branch",
  name: "merge-writer",
  enforcement: "active",
  rules: [{ type: "update" }],
};
const trainRefs = {
  id: 3,
  target: "branch",
  name: "merge-train-refs",
  enforcement: "active",
};
const all = [pull, checks, update];

function check(
  rules: unknown[],
  repository: unknown = config,
  details: unknown = writer,
  rulesets: unknown[] = [trainRefs],
) {
  return verifyMergePolicy(
    "fixture",
    new AbortController().signal,
    async (url, init) => {
      expect(init.redirect).toBe("error");
      switch (new URL(url).pathname) {
        case "/repos/shepherdjerred/monorepo":
          return Response.json(repository);
        case "/repos/shepherdjerred/monorepo/rules/branches/main":
          return Response.json(rules);
        case "/repos/shepherdjerred/monorepo/rulesets":
          return Response.json(rulesets);
        case "/repos/shepherdjerred/monorepo/rulesets/2":
          return Response.json(details);
        default:
          throw new Error("unexpected request");
      }
    },
  );
}

test("only an independent update-only rule, active merge-train-refs ruleset, and mandatory checks allow dispatch", async () => {
  expect(await check(all)).toBe(true);
  expect(await check([pull, checksWithPrCi, update])).toBe(true);
  expect(
    await check([
      pull,
      {
        ...checks,
        parameters: {
          required_status_checks: [{ context: "ci/merge-conflict" }],
        },
      },
      update,
    ]),
  ).toBe(false);
  expect(await check(all, config, writer, [])).toBe(false);
  expect(
    await check(all, config, writer, [
      { ...trainRefs, enforcement: "disabled" },
    ]),
  ).toBe(false);
  expect(
    await check(all, config, writer, [{ ...trainRefs, target: "tag" }]),
  ).toBe(false);
  expect(await check([pull, checks])).toBe(false);
  expect(await check([checks, update])).toBe(false);
  expect(await check([pull, { ...checks, ruleset_id: 2 }, update])).toBe(false);
  expect(
    await check([pull, checks, { ...update, ruleset_source: "other" }]),
  ).toBe(false);
  expect(
    await check(all, config, { ...writer, rules: [...writer.rules, pull] }),
  ).toBe(false);
  expect(await check(all, config, { ...writer, id: 3 })).toBe(false);
  expect(await check(all, { ...config, allow_auto_merge: true })).toBe(false);
  expect(await check(all, {})).toBe(false);
});

test("bot auto-rebase allowlist permits only repository automation bots", () => {
  expect(isAllowlistedBotLogin("long-summer-intern[bot]")).toBe(true);
  expect(isAllowlistedBotLogin("app/long-summer-intern")).toBe(true);
  expect(isAllowlistedBotLogin("renovate[bot]")).toBe(true);
  expect(isAllowlistedBotLogin("app/renovate")).toBe(true);

  expect(isAllowlistedBotLogin("shepherdjerred")).toBe(false);
  expect(isAllowlistedBotLogin("dependabot[bot]")).toBe(false);
  expect(isAllowlistedBotLogin("claude[bot]")).toBe(false);
  expect(isAllowlistedBotLogin("")).toBe(false);
});

test("bot auto-rebase reason filter admits stale-base/transient evictions and rejects conflicts and CI failures", () => {
  expect(
    isAutoRebaseEligibleReason(
      `PR #42 at ${"a".repeat(40)} needs parent ${"b".repeat(40)}. After the publisher resubmits...`,
    ),
  ).toBe(true);
  expect(
    isAutoRebaseEligibleReason(
      "GitHub rejected Merge Train landing (Base branch was modified. Review and try the merge again.)",
    ),
  ).toBe(true);
  expect(
    isAutoRebaseEligibleReason(
      "PR #101 changed state or head before Merge Train assembly. Resubmit with the current head.",
    ),
  ).toBe(true);
  expect(
    isAutoRebaseEligibleReason(
      "GitHub could not stage PR #101 (HTTP 502): Bad Gateway.",
    ),
  ).toBe(true);

  expect(
    isAutoRebaseEligibleReason(
      "PR #101 has a merge conflict against main. Rebase onto main and resolve conflicts.",
    ),
  ).toBe(false);
  expect(
    isAutoRebaseEligibleReason(
      "GitHub rejected Merge Train landing (Pull Request is not mergeable)",
    ),
  ).toBe(false);
  expect(
    isAutoRebaseEligibleReason("Merge Train CI #42 failed (test, lint)"),
  ).toBe(false);
  expect(isAutoRebaseEligibleReason("ci/code-review failed")).toBe(false);
  expect(isAutoRebaseEligibleReason("ci/merge-conflict failed")).toBe(false);
  expect(isAutoRebaseEligibleReason("Standalone PR pipeline #99 failed")).toBe(
    false,
  );
});
