import { describe, expect, test, vi } from "vitest";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type {
  RankedRenovateUpdate,
  RenovateRankingSnapshot,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  candidatesForDispatch,
  reconcilePublications,
} from "#activities/renovate/dispatch-state.ts";
import type {
  BundlePullRequest,
  RenovateGitHub,
} from "#activities/renovate/publication.ts";
import type {
  DispatchRecord,
  Publication,
} from "#activities/renovate/store.ts";
import { recordFailure } from "./backoff.ts";
import { failedPullRequests } from "./landing.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const HEAD = "b".repeat(40);
const OTHER = "c".repeat(40);
const BRANCH = "chore/renovate-bundle-0123456789abcdef";
const UPDATE: RankedRenovateUpdate = {
  id: "alpha",
  name: "alpha",
  ecosystem: "npm",
  urgency: "medium",
  effort: "m",
  needed: true,
  rationale: "Fixes used behavior.",
  evidenceUrls: [],
  blockers: [],
  bake: {
    state: "ready",
    latestReleaseAt: "2026-10-26T19:00:00.000Z",
    eligibleAt: "2026-11-26T19:00:00.000Z",
    reason: "Released more than 30 days ago.",
  },
  targets: [
    {
      manager: "npm",
      datasource: "npm",
      packageName: "alpha",
      filePath: "packages/alpha/package.json",
      currentValue: "1.0.0",
      targetValue: "2.0.0",
      currentVersion: "1.0.0",
      targetVersion: "2.0.0",
      currentDigest: null,
      digest: null,
    },
  ],
};
const PULL: BundlePullRequest = {
  number: 99,
  url: "https://github.com/example/repo/pull/99",
  headSha: HEAD,
  state: "open",
  mergeable: true,
};

function batch(overrides: Partial<MergeStatus> = {}): MergeStatus {
  return {
    id: "MB-5",
    attempt: 1,
    revision: 1,
    mode: "single",
    members: [{ pr: PULL.number, headSha: HEAD }],
    producer: "renovate",
    state: "queued",
    prepared: null,
    githubRequestId: null,
    commits: [],
    needsAction: false,
    terminal: false,
    reason: null,
    queuePosition: 1,
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW).toISOString(),
    ...overrides,
  };
}
const REJECTED = batch({ state: "needs-action", reason: "CI failed (verify)" });

const unused = () => Promise.reject(new Error("Unexpected GitHub call"));

function scenario(overrides: Partial<Publication> = {}) {
  const publication: Publication = {
    branch: BRANCH,
    title: "chore(deps): update alpha",
    body: "Verified test bundle",
    headSha: HEAD,
    observedHeadSha: HEAD,
    baseSha: "a".repeat(40),
    plannedAt: new Date(NOW - 600_000).toISOString(),
    files: ["packages/alpha/package.json"],
    candidates: [UPDATE],
    prNumber: PULL.number,
    state: "open",
    woodpeckerSeen: true,
    ...overrides,
  };
  const record: DispatchRecord = {
    value: { dispositions: {}, publications: { [BRANCH]: publication } },
  };
  const close = vi.fn<RenovateGitHub["closeConflictedPullRequest"]>(
    async () => true,
  );
  const isMergeQueueUpdate = vi.fn(async () => false);
  const submit = vi.fn(async (): Promise<MergeStatus | undefined> => batch());
  const save = vi.fn(async () => {
    await Promise.resolve();
  });
  return {
    record,
    close,
    isMergeQueueUpdate,
    submit,
    save,
    publication: () => record.value.publications[BRANCH],
    disposition: () => record.value.dispositions[UPDATE.id],
    tick: (
      pr: Partial<BundlePullRequest> = {},
      options: { autoMerge?: boolean; receipt?: boolean } = {},
    ) =>
      reconcilePublications({
        record,
        github: {
          token: "ghs_test",
          slug: "example/repo",
          findPullRequest: async () => ({ ...PULL, ...pr }),
          isMergeQueueUpdate,
          closeConflictedPullRequest: close,
          branchHead: unused,
          mainChangesSince: unused,
          createRecoveredPullRequest: unused,
          openWorkPaths: unused,
        },
        canPublish: async () => true,
        stillEligible: () => true,
        hasReceipt: async () => options.receipt ?? true,
        autoMerge: options.autoMerge ?? true,
        submit,
        now: NOW,
        save,
      }),
  };
}

function offered(record: DispatchRecord, now: number, id = UPDATE.id) {
  const snapshot: RenovateRankingSnapshot = {
    scannedAt: new Date(now - 60_000).toISOString(),
    baseSha: "a".repeat(40),
    coverage: "complete",
    warnings: [],
    candidates: [{ ...UPDATE, id }],
  };
  return candidatesForDispatch(snapshot, record, now).length === 1;
}

describe("Renovate bundle landing", () => {
  test("submits the verified head on every run and records its batch", async () => {
    const { tick, submit, publication, disposition } = scenario();
    await tick();
    await tick();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({ number: PULL.number, headSha: HEAD }),
      "ghs_test",
    );
    expect(publication()?.mergeBatch).toEqual({ id: "MB-5", state: "queued" });
    expect(disposition()).toMatchObject({
      status: "published",
      reason: "In the merge queue as MB-5.",
    });
  });

  test("does nothing while the flag is off", async () => {
    const { tick, submit, disposition } = scenario();
    await tick({ mergeable: false }, { autoMerge: false });
    expect(submit).not.toHaveBeenCalled();
    expect(disposition()?.reason).toBe("Verified bundle is open for review.");
  });

  test("waits for the Woodpecker receipt", async () => {
    const { tick, submit } = scenario({ woodpeckerSeen: false });
    await expect(tick({}, { receipt: false })).resolves.toBe(true);
    expect(submit).not.toHaveBeenCalled();
    await expect(tick()).resolves.toBe(false);
    expect(submit).toHaveBeenCalledOnce();
  });

  test("leaves an update larger than M to a person", async () => {
    const { tick, submit, disposition } = scenario({
      candidates: [UPDATE, { ...UPDATE, id: "beta", effort: "l" }],
    });
    await tick();
    expect(submit).not.toHaveBeenCalled();
    expect(disposition()?.reason).toContain("larger than M");
  });

  test("never submits or closes a PR with other commits, and does not hold the queue for it", async () => {
    const { tick, submit, close, disposition, record } = scenario({
      failed: true,
    });
    await expect(
      tick({ headSha: OTHER, mergeable: false }, { receipt: false }),
    ).resolves.toBe(false);
    expect(submit).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(disposition()?.status).toBe("blocked");
    expect(failedPullRequests(record).size).toBe(0);
  });

  test("follows a head that the merge queue updated", async () => {
    const { tick, submit, isMergeQueueUpdate } = scenario();
    await tick();
    isMergeQueueUpdate.mockResolvedValue(true);
    await tick({ headSha: OTHER }, { receipt: false });
    expect(isMergeQueueUpdate).toHaveBeenCalledWith(HEAD, OTHER);
    expect(submit).toHaveBeenLastCalledWith(
      expect.objectContaining({ headSha: OTHER }),
      "ghs_test",
    );
  });

  test("closes a conflicted PR and offers its updates again", async () => {
    const { tick, submit, close, save, publication, disposition, record } =
      scenario();
    submit.mockResolvedValue(REJECTED);
    save.mockImplementationOnce(async () => {
      await Promise.resolve();
      expect(publication()?.retiring).toBe(true);
      expect(close).not.toHaveBeenCalled();
    });
    await tick({ mergeable: false });
    expect(save).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledWith(PULL.number, HEAD);
    expect(publication()).toBeUndefined();
    expect(disposition()?.status).toBe("queued");
    expect(offered(record, NOW)).toBe(true);
  });

  test("requeues after a crash between closing and saving", async () => {
    const { tick, publication, record } = scenario({ retiring: true });
    await tick({ state: "closed" });
    expect(publication()).toBeUndefined();
    expect(offered(record, NOW)).toBe(true);
  });

  test("does not retry an update whose PR a person closed", async () => {
    const { tick, record } = scenario();
    await tick({ state: "closed" });
    expect(offered(record, NOW + 30 * DAY)).toBe(false);
  });

  test.each([
    ["the PR is still queued", batch(), false],
    ["GitHub has not finished its check", REJECTED, null],
  ])("keeps the PR open when %s", async (_label, status, mergeable) => {
    const { tick, submit, close, publication } = scenario();
    submit.mockResolvedValue(status);
    await tick({ mergeable });
    expect(close).not.toHaveBeenCalled();
    expect(publication()?.failed).not.toBe(true);
  });

  test("leaves a failed PR open with its reason and releases its files", async () => {
    const { tick, submit, close, disposition, record } = scenario();
    submit.mockResolvedValue(REJECTED);
    await expect(tick()).resolves.toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(disposition()).toMatchObject({
      status: "blocked",
      prUrl: PULL.url,
      reason: expect.stringContaining("CI failed (verify)"),
    });
    expect(failedPullRequests(record)).toEqual(new Set([PULL.number]));
    // The same version waits for the open PR. A new version does not.
    expect(offered(record, NOW + 30 * DAY)).toBe(false);
    expect(offered(record, NOW + DAY, "alpha-next")).toBe(true);
    submit.mockResolvedValue(batch({ attempt: 2 }));
    await tick();
    expect(failedPullRequests(record).size).toBe(0);
  });

  test("backs off when a failed PR later conflicts", async () => {
    const { tick, submit, record } = scenario();
    submit.mockResolvedValue(REJECTED);
    await tick();
    await tick({ mergeable: null });
    await tick({ mergeable: false });
    expect(offered(record, NOW + 60_000)).toBe(false);
    expect(offered(record, NOW + DAY)).toBe(true);
  });

  test("shows a queue outage and retries without failing the run", async () => {
    const { tick, submit, disposition } = scenario();
    submit.mockRejectedValueOnce(new Error("Merge submission failed (503)"));
    await expect(tick()).resolves.toBe(false);
    expect(disposition()?.reason).toContain("503");
    await tick();
    expect(disposition()?.reason).toBe("In the merge queue as MB-5.");
  });
});

test("doubles the wait between failures up to 14 daily scans", () => {
  const record: DispatchRecord = {
    value: { dispositions: {}, publications: {} },
  };
  const waits = Array.from({ length: 6 }, () => {
    recordFailure(record, UPDATE.id, NOW);
    const retryAt = record.value.failures?.[UPDATE.id]?.retryAt ?? "";
    return (Date.parse(retryAt) - NOW) / DAY + 0.5;
  });
  expect(waits).toEqual([1, 2, 4, 8, 14, 14]);
});
