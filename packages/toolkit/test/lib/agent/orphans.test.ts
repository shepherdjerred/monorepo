import { describe, expect, test, vi } from "vitest";
import { classifyPullRequestOwnership } from "@shepherdjerred/agent-identity/pr-ownership";
import {
  ALL_OWNER_OPEN_PR_SEARCH_ARGS,
  OPEN_MONOREPO_PR_DETAIL_ARGS,
  listAllOwnerOpenPullRequests,
  listOpenMonorepoPullRequestsDetailed,
  prOwnershipReportToOrphans,
  summarizeStatusCheckRollup,
} from "#commands/pr/ownership/github.ts";
import {
  MONOREPO_REPOSITORY,
  OPEN_MONOREPO_PR_ARGS,
  listOpenMonorepoPullRequests,
  retainOpenMonorepoPullRequests,
  type PullRequestListRunner,
} from "#lib/agent/orphans.ts";
import type { PrOrphan } from "@shepherdjerred/agent-identity/ownership-contract";

function orphan(refId: string, url: string | null = null): PrOrphan {
  return {
    refId,
    title: refId,
    url,
    status: "open",
    agentKeys: ["claude-code:root"],
    rootKeys: ["claude-code:root"],
  };
}

describe("retainOpenMonorepoPullRequests", () => {
  test("keeps registry rows whose monorepo pull request is open", () => {
    const items = [
      orphan("shepherdjerred/monorepo#12"),
      orphan(
        "shepherdjerred/monorepo#13",
        "https://github.com/shepherdjerred/monorepo/pull/13",
      ),
      orphan("other/repo#12", "https://github.com/other/repo/pull/12"),
      orphan("shepherdjerred/monorepo#99"),
    ];
    expect(
      retainOpenMonorepoPullRequests(items, new Set([12, 13])).map(
        (item) => item.refId,
      ),
    ).toEqual(["shepherdjerred/monorepo#12", "shepherdjerred/monorepo#13"]);
  });

  test("matches a GitHub URL stored as the ref id", () => {
    const items = [
      orphan("https://github.com/shepherdjerred/monorepo/pull/44"),
    ];
    expect(retainOpenMonorepoPullRequests(items, new Set([44]))).toHaveLength(
      1,
    );
  });
});

describe("listOpenMonorepoPullRequests", () => {
  test("asks gh for open monorepo pull requests and returns their numbers", async () => {
    const run = vi.fn<PullRequestListRunner>(async () => ({
      success: true,
      data: [
        {
          number: 12,
          url: "https://github.com/shepherdjerred/monorepo/pull/12",
        },
      ],
    }));
    const lookup = await listOpenMonorepoPullRequests(run);
    expect(run).toHaveBeenCalledWith(
      OPEN_MONOREPO_PR_ARGS,
      MONOREPO_REPOSITORY,
    );
    expect(lookup).toEqual({ ok: true, numbers: new Set([12]) });
  });

  test("returns a warning instead of an empty set when gh fails", async () => {
    const failed = await listOpenMonorepoPullRequests(async () => ({
      success: false,
      error: "authentication required",
    }));
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.warning).toContain("authentication required");
      expect(failed.warning).toContain("Showing registry candidates");
    }
    const thrown = await listOpenMonorepoPullRequests(() => {
      throw new Error("gh not found");
    });
    expect(thrown.ok).toBe(false);
    if (!thrown.ok) expect(thrown.warning).toContain("gh not found");
  });
});

describe("detailed PR listing and classifier projection", () => {
  test("summarizes statusCheckRollup accurately", () => {
    expect(summarizeStatusCheckRollup([])).toBeNull();
    expect(
      summarizeStatusCheckRollup([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { status: "COMPLETED", conclusion: "FAILURE" },
      ]),
    ).toBe("FAILING");
    expect(
      summarizeStatusCheckRollup([
        { status: "IN_PROGRESS", conclusion: null },
        { status: "COMPLETED", conclusion: "SUCCESS" },
      ]),
    ).toBe("PENDING");
    expect(
      summarizeStatusCheckRollup([
        { status: "COMPLETED", conclusion: "SUCCESS" },
        { state: "SUCCESS" },
      ]),
    ).toBe("PASSING");
  });

  test("parses detailed monorepo PRs and all-owner search PRs", async () => {
    const detailed = await listOpenMonorepoPullRequestsDetailed(
      async (args, repo) => {
        expect(args).toEqual(OPEN_MONOREPO_PR_DETAIL_ARGS);
        expect(repo).toBe(MONOREPO_REPOSITORY);
        return {
          success: true,
          data: [
            {
              number: 6749,
              title: "feat: ownership",
              url: "https://github.com/shepherdjerred/monorepo/pull/6749",
              author: { login: "shepherdjerred", is_bot: false },
              isDraft: false,
              headRefName: "feat/ownership",
              baseRefName: "main",
              mergeable: "CONFLICTING",
              statusCheckRollup: [
                { status: "COMPLETED", conclusion: "FAILURE" },
              ],
              labels: [{ name: "ci" }],
              updatedAt: "2026-12-22T00:00:00.000Z",
            },
          ],
        };
      },
    );
    expect(detailed.ok).toBe(true);
    if (detailed.ok) {
      expect(detailed.prs[0]).toMatchObject({
        repo: "shepherdjerred/monorepo",
        number: 6749,
        checks: "FAILING",
        mergeable: "CONFLICTING",
        labels: ["ci"],
      });
    }

    const search = await listAllOwnerOpenPullRequests(async (args) => {
      expect(args).toEqual(ALL_OWNER_OPEN_PR_SEARCH_ARGS);
      return {
        success: true,
        data: [
          {
            number: 9,
            title: "feat: dotfiles",
            url: "https://github.com/shepherdjerred/dotfiles/pull/9",
            author: { login: "renovate[bot]" },
            isDraft: false,
            labels: [],
            repository: { nameWithOwner: "shepherdjerred/dotfiles" },
            updatedAt: "2026-12-22T00:00:00.000Z",
          },
        ],
      };
    });
    expect(search.ok).toBe(true);
    if (search.ok) {
      expect(search.prs[0]).toMatchObject({
        repo: "shepherdjerred/dotfiles",
        number: 9,
        isBot: true,
      });
    }
  });

  test("projects non-active classified PRs into PrOrphan records", () => {
    const report = classifyPullRequestOwnership({
      openPrs: [
        {
          repo: "shepherdjerred/monorepo",
          number: 100,
          title: "Unowned PR",
          url: "https://github.com/shepherdjerred/monorepo/pull/100",
          authorLogin: "shepherdjerred",
          draft: false,
          branch: "feat/unowned",
          baseRefName: "main",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          repo: "shepherdjerred/monorepo",
          number: 101,
          title: "Release Please",
          url: "https://github.com/shepherdjerred/monorepo/pull/101",
          authorLogin: "release-please[bot]",
          draft: false,
          branch: "release-please--branches--main",
          baseRefName: "main",
          updatedAt: "2026-12-22T00:00:00.000Z",
        },
      ],
      links: [],
      agents: [],
    });
    const projected = prOwnershipReportToOrphans(report, [], []);
    expect(projected).toEqual([
      {
        refId: "shepherdjerred/monorepo#100",
        title: "Unowned PR",
        url: "https://github.com/shepherdjerred/monorepo/pull/100",
        status: "orphan",
        agentKeys: [],
        rootKeys: [],
      },
    ]);
  });
});
