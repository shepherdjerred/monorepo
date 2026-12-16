import { describe, expect, test, vi } from "vitest";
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
