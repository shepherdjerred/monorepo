import { describe, expect, test, vi } from "vitest";
import type {
  RankedRenovateUpdate,
  RenovateRankingSnapshot,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type * as githubAppToken from "#lib/github-app-token.ts";
import { verificationHash } from "#lib/renovate-verification/contract.ts";
import {
  dispatchRenovateBundle,
  finishIsolatedRenovateDispatch,
  prepareIsolatedRenovateDispatch,
  type IsolatedRenovateDispatchAttempt,
} from "./dispatch.ts";
import {
  createRenovateGitHub,
  woodpeckerHasRoom,
  type BundlePullRequest,
  type RenovateGitHub,
} from "./publication.ts";
import type { DispatchRecord, Publication } from "./store.ts";
import type { VerifiedRenovateBundle } from "./bundle.ts";

const NOW = Date.parse("2026-11-26T19:00:00Z");
const MAIN = "a".repeat(40);
const HEAD = "b".repeat(40);
const SKEWED = "c".repeat(40);
const MAIN_OVERLAP = {
  files: ["packages/alpha/package.json"],
  directories: ["packages/alpha"],
};
const PR: BundlePullRequest = {
  number: 99,
  url: "https://github.com/example/repo/pull/99",
  headSha: HEAD,
  state: "open",
  mergeable: true,
};

const githubApi = vi.hoisted(() => ({
  list: vi.fn(),
  listFiles: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  compare: vi.fn(),
  getCommit: vi.fn(),
  comment: vi.fn(),
}));

vi.mock("octokit", () => ({
  Octokit: class {
    rest = {
      pulls: githubApi,
      repos: {
        compareCommitsWithBasehead: githubApi.compare,
        getCommit: githubApi.getCommit,
      },
      issues: { createComment: githubApi.comment },
    };
    async paginate(method: () => Promise<unknown>) {
      return await method();
    }
  },
}));

vi.mock("#lib/github-app-token.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof githubAppToken>()),
  createGitHubAppInstallationToken: async () => ({ token: "test-token" }),
}));

function candidate(
  id: string,
  overrides: Partial<RankedRenovateUpdate> = {},
): RankedRenovateUpdate {
  return {
    id,
    name: id,
    ecosystem: "npm",
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: "The release fixes behavior used by the workspace.",
    evidenceUrls: [],
    blockers: [],
    bake: {
      state: "ready",
      latestReleaseAt: "2026-10-26T19:00:00.000Z",
      eligibleAt: new Date(NOW).toISOString(),
      reason: "Released more than 30 days ago.",
    },
    targets: [
      {
        manager: "npm",
        datasource: "npm",
        packageName: id,
        filePath: `packages/${id}/package.json`,
        currentValue: "1.0.0",
        targetValue: "2.0.0",
        currentVersion: "1.0.0",
        targetVersion: "2.0.0",
        currentDigest: null,
        digest: null,
      },
    ],
    ...overrides,
  };
}

function fixture(candidates: RankedRenovateUpdate[]) {
  const snapshot: RenovateRankingSnapshot = {
    scannedAt: new Date(NOW - 600_000).toISOString(),
    baseSha: MAIN,
    coverage: "complete",
    warnings: [],
    candidates,
  };
  let state: DispatchRecord = { value: { dispositions: {}, publications: {} } };
  let pr: BundlePullRequest | undefined;
  let remoteSha: string | undefined;
  let now = NOW;
  let saves = 0;
  const store = {
    readRanking: async () => snapshot,
    writeRanking: vi.fn(async () => {
      await Promise.resolve();
    }),
    readDispatch: async () => structuredClone(state),
    writeDispatch: vi.fn(async (record: DispatchRecord) => {
      if (record.etag !== state.etag) throw new Error("ETag conflict");
      state = { value: structuredClone(record.value), etag: String(++saves) };
      return structuredClone(state);
    }),
  };
  const recover = vi.fn<RenovateGitHub["createRecoveredPullRequest"]>(
    async () => {
      pr = PR;
      return { ...PR, baseSha: MAIN, baseAccepted: true };
    },
  );
  const github: RenovateGitHub = {
    token: "mock-token",
    slug: "example/repo",
    findPullRequest: async () => pr,
    branchHead: async (branch) => (branch === "main" ? MAIN : remoteSha),
    createRecoveredPullRequest: recover,
    mainChangesSince: vi.fn(() =>
      Promise.resolve({ paths: new Set<string>() }),
    ),
    openWorkPaths: async () => new Set(),
    isMergeQueueUpdate: async () => false,
    closeConflictedPullRequest: async () => true,
  };
  const published = vi.fn(async (input: Parameters<OpenPr>[0]) => {
    await input.beforePush?.(HEAD);
    pr = PR;
    return { commitHash: HEAD, prUrl: PR.url };
  });
  const withPublicationCheckout = vi.fn<WithPublicationCheckout>(
    async (_input, publish) =>
      publish({ repoDir: "publication-repo", tempDir: "publication-tmp" }),
  );
  return {
    deps: {
      store,
      github: vi.fn(async () => github),
      enabled: vi.fn(async () => true),
      hasRoom: vi.fn(async () => true),
      hasReceipt: vi.fn(async () => false),
      readEnrichment: vi.fn(() => Promise.resolve({})),
      now: () => now,
      openPr: published,
      withPublicationCheckout,
      verifyCommit: vi.fn(async () => {
        await Promise.resolve();
      }),
      overlapScope: vi.fn(async () => {
        await Promise.resolve();
        return MAIN_OVERLAP;
      }),
    },
    github,
    recover,
    state: () => state.value,
    setPublications: (publications: Publication[]) => {
      state.value.publications = Object.fromEntries(
        publications.map((publication) => [publication.branch, publication]),
      );
    },
    setPr: (value: BundlePullRequest | undefined) => {
      pr = value;
    },
    setRemote: (value: string | undefined) => {
      remoteSha = value;
    },
    advance: (milliseconds = 600_000) => {
      now += milliseconds;
    },
  };
}

function plannedPublication(update: RankedRenovateUpdate): Publication {
  return {
    branch: `chore/renovate-bundle-${update.id}`,
    title: "chore(deps): update dependencies",
    body: "Verified test bundle",
    headSha: HEAD,
    baseSha: MAIN,
    plannedAt: new Date(NOW - 600_000).toISOString(),
    files: update.targets.map(({ filePath }) => filePath),
    candidates: [update],
    woodpeckerSeen: false,
  };
}

function moveMain(github: RenovateGitHub, paths: string[], head?: string) {
  github.branchHead = async (branch) => (branch === "main" ? SKEWED : head);
  return vi.spyOn(github, "mainChangesSince").mockResolvedValue({
    paths: new Set(paths),
  });
}

type DispatchDependencies = NonNullable<
  Parameters<typeof dispatchRenovateBundle>[1]
>;
type Execute = NonNullable<DispatchDependencies["execute"]>;
type OpenPr = NonNullable<DispatchDependencies["openPr"]>;
type WithPublicationCheckout = NonNullable<
  DispatchDependencies["withPublicationCheckout"]
>;
const PATCH = "fixture patch\n";

function isolatedAttempt(
  candidates: RankedRenovateUpdate[],
): IsolatedRenovateDispatchAttempt & {
  verified: NonNullable<IsolatedRenovateDispatchAttempt["verified"]>;
} {
  const candidateIds = candidates.map(({ id }) => id);
  const diffSha256 = verificationHash(PATCH);
  return {
    result: {
      candidateIds,
      attemptedCandidateIds: candidateIds,
      dispositions: [],
    },
    verified: {
      baseSha: MAIN,
      patch: PATCH,
      diffSha256,
      changedFiles: candidates.flatMap(({ targets }) =>
        targets.map(({ filePath }) => filePath),
      ),
      pins: "Untrusted demo text",
      receipt: {
        version: 1,
        baseSha: MAIN,
        diffSha256,
        verificationSha256: "d".repeat(64),
      },
    },
  };
}

function executor(): ReturnType<typeof vi.fn<Execute>> {
  return vi.fn<Execute>(async (input, publish) => {
    const chosen = input.candidates[0];
    if (chosen === undefined) throw new Error("Expected a candidate");
    const bundle: VerifiedRenovateBundle = {
      baseSha: MAIN,
      candidates: [chosen],
      candidateIds: [chosen.id],
      changedFiles: chosen.targets.map(({ filePath }) => filePath),
      diffSha256: chosen.id,
      patch: PATCH,
      signal: new AbortController().signal,
      demo: "Verified before/after pins",
      verificationSummary: "Checks passed",
    };
    const publication = await publish(bundle);
    return {
      publication,
      candidateIds: [chosen.id],
      attemptedCandidateIds: [chosen.id],
      dispositions: [],
    };
  });
}

async function submitWithLostPrResponse() {
  const scenario = fixture([candidate("alpha")]);
  const execute = executor();
  scenario.deps.openPr.mockImplementationOnce(async (input) => {
    await input.beforePush?.(HEAD);
    scenario.setRemote(HEAD);
    throw new Error("PR creation response was lost");
  });
  await expect(
    dispatchRenovateBundle({}, { ...scenario.deps, execute }),
  ).rejects.toThrow("response was lost");
  return { ...scenario, execute };
}

function mockMismatchedRecoveredPr(readbackHeadSha = HEAD): void {
  const data = {
    number: PR.number,
    node_id: "app-created-node",
    html_url: PR.url,
    head: { sha: HEAD },
    base: { sha: SKEWED },
    state: "open",
  };
  githubApi.create.mockResolvedValueOnce({ data });
  githubApi.get.mockResolvedValueOnce({
    data: { ...data, head: { sha: readbackHeadSha } },
  });
}

describe("Renovate dispatch", () => {
  test("does not offer manual targets from old or grouped snapshots", async () => {
    const routine = candidate("routine");
    const forum = { ...routine.targets[0]!, datasource: "custom.xenforo" };
    const mixed = candidate("mixed", { targets: [routine.targets[0]!, forum] });
    const pathOnly = candidate("path-only", {
      targets: [
        {
          ...forum,
          datasource: null,
          filePath: "packages/ops-model/src/forum-bundle-policy.json",
        },
      ],
    });
    const mirror = candidate("mirror-only", {
      targets: [
        {
          ...routine.targets[0]!,
          packageName: "the-storm/Chunky",
          datasource: "custom.modrinth",
          filePath: "packages/mc-harness/src/pins.ts",
        },
      ],
    });
    const { deps } = fixture([routine, mixed, pathOnly, mirror]);
    const execute = executor();
    await dispatchRenovateBundle({ preview: true }, { ...deps, execute });
    expect(execute.mock.calls[0]?.[0].candidates.map(({ id }) => id)).toEqual([
      "routine",
    ]);
  });
  test("does not admit bundles when a paused or backlogged Woodpecker reports idle workers", () => {
    const queue = {
      paused: false,
      stats: {
        worker_count: 3,
        running_count: 2,
        pending_count: 0,
      },
    };
    expect(woodpeckerHasRoom(queue)).toBe(true);
    expect(woodpeckerHasRoom({ ...queue, paused: true })).toBe(false);
    expect(
      woodpeckerHasRoom({
        ...queue,
        stats: { ...queue.stats, pending_count: 1 },
      }),
    ).toBe(false);
    expect(
      woodpeckerHasRoom({
        ...queue,
        stats: { ...queue.stats, running_count: 3 },
      }),
    ).toBe(false);
  });
  test("offers every eligible update in urgency and effort order without publishing a preview", async () => {
    const updates = [
      candidate("s"),
      candidate("urgent", { urgency: "high", effort: "m" }),
      candidate("oversized", { effort: "l" }),
      candidate("low", { urgency: "low" }),
      candidate("baking", {
        bake: { state: "waiting", eligibleAt: null, reason: "waiting" },
      }),
      candidate("unneeded", { needed: false }),
    ];
    const { deps } = fixture(updates);
    const execute = executor();
    const result = await dispatchRenovateBundle(
      { preview: true },
      { ...deps, execute },
    );
    expect(result.outcome).toBe("preview");
    expect(execute.mock.calls[0]?.[0].candidates.map(({ id }) => id)).toEqual([
      "urgent",
      "s",
      "low",
    ]);
    expect(deps.github).not.toHaveBeenCalled();
    expect(deps.withPublicationCheckout).not.toHaveBeenCalled();
    expect(deps.store.writeDispatch).not.toHaveBeenCalled();
  });

  test("holds capacity failures, then waits for an exact CI receipt before offering independent work", async () => {
    const { deps, state } = fixture([candidate("alpha"), candidate("beta")]);
    const execute = executor();
    deps.hasRoom.mockResolvedValueOnce(false);
    await dispatchRenovateBundle({}, { ...deps, execute });
    expect(state().dispositions["alpha"]?.reason).toBe(
      "Woodpecker is at capacity.",
    );
    expect(execute).not.toHaveBeenCalled();
    await dispatchRenovateBundle({}, { ...deps, execute });
    expect(state().dispositions["alpha"]?.status).toBe("published");
    expect(deps.withPublicationCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        baseSha: MAIN,
        patch: PATCH,
        diffSha256: "alpha",
      }),
      expect.any(Function),
    );
    expect(deps.openPr).toHaveBeenCalledWith(
      expect.objectContaining({
        repoDir: "publication-repo",
        tempDir: "publication-tmp",
      }),
    );
    expect(deps.verifyCommit).toHaveBeenCalledWith(
      expect.objectContaining({ repoDir: "publication-repo" }),
      HEAD,
    );
    await dispatchRenovateBundle({}, { ...deps, execute });
    expect(state().dispositions["beta"]?.reason).toContain("acknowledge");
    expect(deps.hasReceipt).toHaveBeenCalledWith(PR.number, HEAD);
    expect(deps.openPr).toHaveBeenCalledTimes(1);
    deps.hasReceipt.mockResolvedValue(true);
    const observe = vi.fn<Execute>(async () => ({
      candidateIds: [],
      attemptedCandidateIds: [],
      dispositions: [],
    }));
    await dispatchRenovateBundle({}, { ...deps, execute: observe });
    expect(observe.mock.calls[0]?.[0].candidates.map(({ id }) => id)).toEqual([
      "beta",
    ]);
  });

  test("publishes on the verified base after unrelated main commits", async () => {
    const { deps, github, state } = fixture([candidate("alpha")]);
    const compare = moveMain(github, ["packages/other/src/index.ts"]);
    await dispatchRenovateBundle({}, { ...deps, execute: executor() });
    expect(state().dispositions["alpha"]?.status).toBe("published");
    expect(Object.values(state().publications)[0]).toMatchObject({
      baseSha: MAIN,
      mainOverlap: MAIN_OVERLAP,
    });
    expect(compare).toHaveBeenCalledWith(MAIN, SKEWED);
    expect(deps.openPr.mock.calls[0]?.[0].body).toContain(MAIN);
  });

  test("queues a bundle when main changed something it affects", async () => {
    const { deps, github, state } = fixture([candidate("alpha")]);
    moveMain(github, ["packages/alpha/src/index.ts"]);
    await dispatchRenovateBundle({}, { ...deps, execute: executor() });
    expect(state().dispositions["alpha"]).toMatchObject({
      status: "queued",
      reason: expect.stringContaining("Main changed packages/alpha"),
    });
    expect(state().publications).toEqual({});
    expect(deps.openPr).not.toHaveBeenCalled();
  });

  test("does not journal or push when main overlaps after the first check", async () => {
    const { deps, github, state } = fixture([candidate("alpha")]);
    moveMain(github, [])
      .mockResolvedValueOnce({ paths: new Set() })
      .mockResolvedValueOnce({ paths: new Set(["renovate.json"]) });
    await expect(
      dispatchRenovateBundle({}, { ...deps, execute: executor() }),
    ).rejects.toThrow("Main changed renovate.json");
    expect(state().publications).toEqual({});
  });

  test("does not journal or push when new open work reserves a verified file", async () => {
    const update = candidate("alpha");
    const { deps, github, state } = fixture([update]);
    const occupied = new Set(update.targets.map(({ filePath }) => filePath));
    vi.spyOn(github, "openWorkPaths")
      .mockResolvedValueOnce(new Set())
      .mockResolvedValueOnce(new Set())
      .mockResolvedValueOnce(occupied);
    await expect(
      dispatchRenovateBundle({}, { ...deps, execute: executor() }),
    ).rejects.toThrow("Dependency bundle admission changed before push");
    expect(state().publications).toEqual({});
  });

  test("recovers a pushed branch after ambiguous failure without pushing it again", async () => {
    const { deps, recover, state, advance, execute } =
      await submitWithLostPrResponse();
    expect(
      Object.values(state().publications).map(({ headSha }) => headSha),
    ).toEqual([HEAD]);
    advance();
    await dispatchRenovateBundle({}, { ...deps, execute });
    expect(recover).toHaveBeenCalledWith(
      expect.objectContaining<Partial<Publication>>({ headSha: HEAD }),
      expect.any(Function),
    );
    expect(state().dispositions["alpha"]?.status).toBe("published");
    expect(deps.openPr).toHaveBeenCalledTimes(1);
  });
});

test("does not repeat an identical failure within a later scan", async () => {
  const { deps, advance } = fixture([candidate("alpha")]);
  const execute = vi.fn<Execute>(async () => ({
    candidateIds: [],
    attemptedCandidateIds: ["alpha"],
    dispositions: [{ id: "alpha", status: "failed", reason: "Tests failed" }],
  }));
  const scan = async () => {
    const snapshot = await deps.store.readRanking();
    snapshot.scannedAt = new Date(deps.now()).toISOString();
    await dispatchRenovateBundle({}, { ...deps, execute });
    advance();
    await dispatchRenovateBundle({}, { ...deps, execute });
  };
  await scan();
  expect(execute).toHaveBeenCalledTimes(1);
  advance(24 * 60 * 60 * 1000);
  await scan();
  expect(execute).toHaveBeenCalledTimes(2);
  advance(24 * 60 * 60 * 1000);
  await scan();
  expect(execute).toHaveBeenCalledTimes(2);
});

describe("Renovate dispatch proposal input", () => {
  test("bounds only the isolated handoff and keeps all candidates and reserved paths", async () => {
    const high = candidate("alpha", { urgency: "high" });
    const lower = Array.from({ length: 13 }, (_, index) =>
      candidate(`candidate-${String(index).padStart(2, "0")}`),
    );
    const last = candidate("omega", { urgency: "low" });
    const { deps, github } = fixture([last, ...lower, high]);
    const reservedPaths = [
      "packages/open-pr/package.json",
      "packages/open-pr/bun.lock",
    ];
    vi.spyOn(github, "openWorkPaths").mockResolvedValue(new Set(reservedPaths));
    const small = { packageName: last.name, state: "complete" } as const;
    const enrichment = {
      [high.id]: [
        { packageName: "é".repeat(70_000), state: "complete" } as const,
      ],
      [last.id]: [small],
    };
    const readEnrichment = vi.fn(() => Promise.resolve(enrichment));
    const candidates = [high, ...lower, last];

    await expect(
      prepareIsolatedRenovateDispatch({}, { ...deps, readEnrichment }),
    ).resolves.toEqual({
      outcome: "ready",
      input: {
        candidates,
        reservedPaths,
        rankedBaseSha: MAIN,
        enrichmentByCandidate: { [last.id]: [small] },
      },
    });
    expect(deps.openPr).not.toHaveBeenCalled();
    const execute = executor();
    await dispatchRenovateBundle(
      { preview: true },
      { ...deps, execute, readEnrichment },
    );
    expect(execute.mock.calls[0]?.[0]).toEqual({
      candidates,
      reservedPaths: [],
      rankedBaseSha: MAIN,
      enrichmentByCandidate: enrichment,
    });
  });

  test("continues isolated preview when release-note storage fails", async () => {
    const update = candidate("alpha");
    const { deps } = fixture([update]);
    const readEnrichment = vi.fn().mockRejectedValue(new Error("S3 timeout"));
    await expect(
      prepareIsolatedRenovateDispatch(
        { preview: true },
        { ...deps, readEnrichment },
      ),
    ).resolves.toEqual({
      outcome: "ready",
      input: {
        candidates: [update],
        reservedPaths: [],
        rankedBaseSha: MAIN,
        enrichmentByCandidate: {},
      },
    });
    expect(deps.github).not.toHaveBeenCalled();
  });

  test("fails before reading evidence when required reserved paths exhaust the Temporal budget", async () => {
    const { deps, github } = fixture([candidate("alpha")]);
    const directory = "nested-namespace/".repeat(60);
    const reservedPaths = new Set(
      Array.from(
        { length: 2100 },
        (_, index) => `packages/${String(index)}/${directory}package.json`,
      ),
    );
    vi.spyOn(github, "openWorkPaths").mockResolvedValue(reservedPaths);
    const readEnrichment = vi.fn();
    await expect(
      prepareIsolatedRenovateDispatch({}, { ...deps, readEnrichment }),
    ).rejects.toThrow("Temporal payload budget");
    expect(readEnrichment).not.toHaveBeenCalled();
    expect(deps.openPr).not.toHaveBeenCalled();
  });
});

describe("Isolated Renovate dispatch", () => {
  test("keeps preview read-only and omits the patch from its result", async () => {
    const update = candidate("alpha");
    const { deps } = fixture([update]);
    const request = { preview: true };
    const attempt = isolatedAttempt([update]);
    await expect(
      prepareIsolatedRenovateDispatch(request, deps),
    ).resolves.toMatchObject({
      outcome: "ready",
      input: { candidates: [update], rankedBaseSha: MAIN, reservedPaths: [] },
    });
    await expect(
      finishIsolatedRenovateDispatch(request, attempt, deps),
    ).resolves.toEqual({
      outcome: "preview",
      result: {
        ...attempt.result,
        publication: {
          status: "queued",
          reason: "Preview verified the bundle in an isolated Kubernetes Job.",
        },
      },
    });
    expect(deps.github).not.toHaveBeenCalled();
    expect(deps.store.writeDispatch).not.toHaveBeenCalled();
    expect(deps.withPublicationCheckout).not.toHaveBeenCalled();
  });

  test("publishes fresh authoritative targets in original proposal order", async () => {
    const alpha = candidate("alpha");
    const beta = candidate("beta");
    const { deps, state } = fixture([alpha, beta]);
    const signal = new AbortController().signal;
    const attempt = isolatedAttempt([beta, alpha]);
    await expect(
      finishIsolatedRenovateDispatch({}, attempt, deps, signal),
    ).resolves.toEqual({
      outcome: "processed",
      result: {
        ...attempt.result,
        publication: {
          status: "published",
          prUrl: PR.url,
          prNumber: PR.number,
          headSha: HEAD,
        },
      },
    });
    expect(deps.withPublicationCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: PATCH,
        diffSha256: attempt.verified.diffSha256,
        signal,
      }),
      expect.any(Function),
    );
    const submitted = deps.openPr.mock.calls[0]?.[0];
    expect(submitted?.title).toBe("chore(deps): update beta, alpha");
    expect(submitted?.body).toContain(
      attempt.verified.receipt.verificationSha256,
    );
    expect(submitted?.body).not.toContain(attempt.verified.pins);
    expect(Object.values(state().publications)[0]?.candidates).toEqual([
      beta,
      alpha,
    ]);
    await expect(
      finishIsolatedRenovateDispatch({}, attempt, deps, signal),
    ).resolves.toMatchObject({ outcome: "idle" });
    expect(deps.openPr).toHaveBeenCalledTimes(1);
    expect(Object.values(state().publications)[0]?.headSha).toBe(HEAD);
  });

  test("checks the publishing flag again after isolated verification", async () => {
    const update = candidate("alpha");
    const { deps } = fixture([update]);
    await expect(
      prepareIsolatedRenovateDispatch({}, deps),
    ).resolves.toMatchObject({
      outcome: "ready",
    });
    deps.enabled.mockResolvedValue(false);
    await expect(
      finishIsolatedRenovateDispatch({}, isolatedAttempt([update]), deps),
    ).resolves.toEqual({
      outcome: "queued",
      reason: "Publishing is paused by the Temporal flag.",
    });
    expect(deps.openPr).not.toHaveBeenCalled();
  });

  test("keeps finished results when Woodpecker fills up during verification", async () => {
    const verified = candidate("alpha");
    const publishing = fixture([verified]);
    publishing.deps.hasRoom.mockResolvedValue(false);
    await expect(
      finishIsolatedRenovateDispatch(
        {},
        isolatedAttempt([verified]),
        publishing.deps,
      ),
    ).resolves.toMatchObject({
      outcome: "processed",
      result: { publication: { status: "published" } },
    });

    const failing = fixture([verified]);
    failing.deps.hasRoom.mockResolvedValue(false);
    await finishIsolatedRenovateDispatch(
      {},
      {
        result: {
          candidateIds: [],
          attemptedCandidateIds: ["alpha"],
          dispositions: [
            { id: "alpha", status: "failed", reason: "Typecheck failed." },
          ],
        },
      },
      failing.deps,
    );
    expect(failing.state().dispositions["alpha"]).toMatchObject({
      status: "blocked",
      reason: "Typecheck failed.",
    });
  });

  test("holds publication when the selected candidate leaves the fresh ranking", async () => {
    const update = candidate("alpha");
    const updates = [update, candidate("beta")];
    const { deps } = fixture(updates);
    await expect(
      prepareIsolatedRenovateDispatch({}, deps),
    ).resolves.toMatchObject({
      outcome: "ready",
    });
    updates.shift();
    await expect(
      finishIsolatedRenovateDispatch({}, isolatedAttempt([update]), deps),
    ).resolves.toMatchObject({
      outcome: "queued",
      reason: expect.stringContaining("ranked candidates changed"),
    });
    expect(deps.openPr).not.toHaveBeenCalled();
  });

  test("rechecks open paths before publishing an isolated bundle", async () => {
    const update = candidate("alpha");
    const { deps, github } = fixture([update]);
    const openWork = vi.spyOn(github, "openWorkPaths");
    await prepareIsolatedRenovateDispatch({}, deps);
    openWork.mockResolvedValue(new Set(["packages/alpha/package.json"]));
    await expect(
      finishIsolatedRenovateDispatch({}, isolatedAttempt([update]), deps),
    ).resolves.toMatchObject({
      outcome: "processed",
      result: {
        publication: {
          status: "queued",
          reason: "Open work overlaps the verified bundle.",
        },
      },
    });
    expect(deps.withPublicationCheckout).not.toHaveBeenCalled();
  });

  test("rejects absent, malformed, or mismatched verification evidence before publication", async () => {
    const update = candidate("alpha");
    const { deps } = fixture([update]);
    const { result, verified } = isolatedAttempt([update]);
    await expect(
      finishIsolatedRenovateDispatch({}, { result }, deps),
    ).rejects.toThrow("no native verification receipt");
    for (const receipt of [
      { ...verified.receipt, verificationSha256: "invalid" },
      { ...verified.receipt, baseSha: SKEWED },
      { ...verified.receipt, diffSha256: "e".repeat(64) },
    ]) {
      await expect(
        finishIsolatedRenovateDispatch(
          {},
          { result, verified: { ...verified, receipt } },
          deps,
        ),
      ).rejects.toThrow();
    }
    await expect(
      finishIsolatedRenovateDispatch(
        {},
        { result, verified: { ...verified, patch: "tampered" } },
        deps,
      ),
    ).rejects.toThrow("does not match the proposed bundle");
    expect(deps.github).not.toHaveBeenCalled();
    expect(deps.store.writeDispatch).not.toHaveBeenCalled();
  });
});

function withFailedPullRequests(numbers: number[]) {
  const update = candidate("alpha");
  const setup = fixture([update]);
  setup.setPublications(
    numbers.map((prNumber) => ({
      ...plannedPublication(candidate(`failed-${String(prNumber)}`)),
      prNumber,
      state: "open",
      woodpeckerSeen: true,
      observedHeadSha: HEAD,
      failed: true,
    })),
  );
  const findPublished = setup.github.findPullRequest;
  const find = vi.fn<RenovateGitHub["findPullRequest"]>(async (publication) =>
    publication.prNumber === undefined
      ? findPublished(publication)
      : { ...PR, number: publication.prNumber },
  );
  setup.github.findPullRequest = find;
  return { ...setup, find, update };
}

describe("Renovate failed PR limit", () => {
  test("starts no new bundle while three Renovate PRs are failed", async () => {
    const { deps, state, find } = withFailedPullRequests([12, 7, 9]);
    const execute = executor();
    const reason = expect.stringContaining("#7, #9, #12");
    await expect(
      dispatchRenovateBundle({}, { ...deps, execute }),
    ).resolves.toMatchObject({ outcome: "queued", reason });
    await expect(
      prepareIsolatedRenovateDispatch({}, deps),
    ).resolves.toMatchObject({ outcome: "queued", reason });
    expect(execute).not.toHaveBeenCalled();
    expect(state().dispositions["alpha"]).toMatchObject({
      status: "queued",
      reason,
    });
    // The failed PRs are still read, so closing one resumes new work.
    expect(find).toHaveBeenCalledTimes(6);
    find.mockImplementation(async ({ prNumber = 0 }) => ({
      ...PR,
      number: prNumber,
      state: prNumber === 7 ? "closed" : "open",
    }));
    await dispatchRenovateBundle({}, { ...deps, execute });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  test("publishes a verified bundle and previews while three Renovate PRs are failed", async () => {
    const { deps, update } = withFailedPullRequests([7, 9, 12]);
    await expect(
      prepareIsolatedRenovateDispatch({ preview: true }, deps),
    ).resolves.toMatchObject({ outcome: "ready" });
    await expect(
      finishIsolatedRenovateDispatch({}, isolatedAttempt([update]), deps),
    ).resolves.toMatchObject({
      outcome: "processed",
      result: { publication: { status: "published" } },
    });
  });
});

describe("Renovate recovery conflicts", () => {
  test("holds fresh legacy rankings for both new bundles and pushed branch recovery", async () => {
    const bake: RankedRenovateUpdate["bake"] = {
      state: "ready",
      eligibleAt: new Date(NOW).toISOString(),
      reason: "Legacy group containing an undated digest.",
    };
    const planned = candidate("planned", { bake });
    const { deps, recover, setPublications, setRemote } = fixture([
      planned,
      candidate("new", { bake }),
    ]);
    setPublications([plannedPublication(planned)]);
    setRemote(HEAD);
    const execute = executor();
    await expect(
      dispatchRenovateBundle({}, { ...deps, execute }),
    ).resolves.toEqual({ outcome: "idle" });
    expect(recover).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  test("does not recover an old planned manual-only publication", async () => {
    const original = candidate("xenforo");
    const update = candidate("xenforo", {
      targets: [{ ...original.targets[0]!, datasource: "custom.xenforo" }],
    });
    const { deps, recover, setPublications } = fixture([update]);
    setPublications([plannedPublication(update)]);
    await dispatchRenovateBundle({}, { ...deps, execute: executor() });
    expect(recover).not.toHaveBeenCalled();
  });
  test("reserves a conflicting branch while recovering an independent publication", async () => {
    const alpha = candidate("alpha");
    const beta = candidate("beta");
    const conflicted = plannedPublication(alpha);
    const recoverable = plannedPublication(beta);
    const { deps, github, recover, state, setPublications } = fixture([
      alpha,
      beta,
    ]);
    setPublications([conflicted, recoverable]);
    github.branchHead = async (branch) =>
      branch === "main" ? MAIN : branch === conflicted.branch ? SKEWED : HEAD;
    const execute = executor();

    await dispatchRenovateBundle({}, { ...deps, execute });

    expect(recover).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ branch: recoverable.branch }),
      expect.any(Function),
    );
    expect(state().dispositions[alpha.id]?.status).toBe("blocked");
    expect(state().publications[conflicted.branch]).toEqual(conflicted);
    expect(state().dispositions[beta.id]?.status).toBe("published");
    expect(execute).not.toHaveBeenCalled();
  });

  test("reconciles a retained closed publication with publishing disabled and no dispatch candidates", async () => {
    const update = candidate("alpha");
    const closed: Publication = {
      ...plannedPublication(update),
      state: "closed",
      prNumber: PR.number,
    };
    const { deps, state, setPr, setPublications } = fixture([]);
    setPublications([closed]);
    const execute = executor();
    deps.enabled.mockResolvedValue(false);
    setPr(PR);

    await dispatchRenovateBundle({}, { ...deps, execute });

    expect(state().dispositions[update.id]?.status).toBe("published");
    expect(deps.hasReceipt).toHaveBeenCalledWith(PR.number, PR.headSha);
    expect(execute).not.toHaveBeenCalled();

    setPr({ ...PR, state: "merged" });
    await dispatchRenovateBundle({}, { ...deps, execute });
    expect(state().dispositions[update.id]?.status).toBe("merged");
  });

  test("checks both refs again after journaling a recovery claim", async () => {
    const update = candidate("alpha");
    const planned = plannedPublication(update);
    const { deps, github, recover, state, setPublications } = fixture([update]);
    setPublications([planned]);
    vi.spyOn(github, "branchHead")
      .mockResolvedValueOnce(HEAD)
      .mockResolvedValueOnce(MAIN)
      .mockResolvedValueOnce(SKEWED)
      .mockResolvedValueOnce(MAIN);

    await dispatchRenovateBundle({}, { ...deps, execute: executor() });

    expect(recover).not.toHaveBeenCalled();
    expect(state().dispositions[update.id]?.status).toBe("blocked");
    expect(state().publications[planned.branch]?.headSha).toBe(HEAD);
  });

  test("recovers a journaled bundle after unrelated main commits", async () => {
    const update = candidate("alpha");
    const { deps, github, recover, state, setPublications } = fixture([update]);
    setPublications([
      { ...plannedPublication(update), mainOverlap: MAIN_OVERLAP },
    ]);
    moveMain(github, ["packages/other/src/index.ts"], HEAD);
    await dispatchRenovateBundle({}, { ...deps, execute: executor() });
    expect(state().dispositions[update.id]?.status).toBe("published");
    const acceptsBase = recover.mock.calls[0]?.[1];
    await expect(acceptsBase?.(SKEWED)).resolves.toBe(true);
  });

  test.each([
    {
      label: "main overlaps it",
      record: { mainOverlap: MAIN_OVERLAP },
      reason: "Main changed bun.lock",
    },
    {
      label: "its record predates overlap tracking",
      record: {},
      reason: "did not record what it affects",
    },
  ])(
    "reverifies a journaled bundle when $label",
    async ({ record, reason }) => {
      const update = candidate("alpha");
      const planned = { ...plannedPublication(update), ...record };
      const { deps, github, recover, state, setPublications } = fixture([
        update,
      ]);
      setPublications([planned]);
      const compare = moveMain(github, ["bun.lock"], HEAD);
      deps.hasRoom.mockResolvedValue(false);
      await expect(
        dispatchRenovateBundle({}, { ...deps, execute: executor() }),
      ).resolves.toMatchObject({ outcome: "queued" });
      expect(recover).not.toHaveBeenCalled();
      expect(state().publications).toEqual({});
      expect(compare).toHaveBeenCalledTimes(
        record.mainOverlap === undefined ? 0 : 1,
      );
      expect(reason.length).toBeGreaterThan(0);
    },
  );

  test("reserves a mismatched PR only discovered by reconciliation", async () => {
    const update = candidate("alpha");
    const planned = plannedPublication(update);
    const { deps, recover, state, setPublications, setPr } = fixture([update]);
    setPublications([planned]);
    setPr({ ...PR, headSha: SKEWED });

    await dispatchRenovateBundle({}, { ...deps, execute: executor() });

    expect(recover).not.toHaveBeenCalled();
    expect(state().publications[planned.branch]).toEqual(planned);
    expect(state().dispositions[update.id]).toMatchObject({
      status: "blocked",
      prUrl: PR.url,
    });
  });

  test("preserves a known recovery base mismatch on later exact-head readback", async () => {
    const update = candidate("alpha");
    const planned = plannedPublication(update);
    const { deps, recover, state, setPublications, setPr, setRemote } = fixture(
      [update],
    );
    setPublications([planned]);
    setRemote(HEAD);
    recover.mockImplementationOnce(async () => {
      setPr(PR);
      return { ...PR, baseSha: SKEWED, baseAccepted: false };
    });
    const execute = executor();

    await dispatchRenovateBundle({}, { ...deps, execute });
    await dispatchRenovateBundle({}, { ...deps, execute });

    expect(recover).toHaveBeenCalledTimes(1);
    expect(state().publications[planned.branch]).toMatchObject({
      prNumber: PR.number,
    });
    expect(state().dispositions[update.id]?.status).toBe("blocked");
    expect(deps.hasReceipt).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  test("holds a previously pushed commit when the eligibility snapshot expires", async () => {
    const { deps, recover, advance, execute } =
      await submitWithLostPrResponse();
    advance(37 * 60 * 60 * 1000);
    await expect(
      dispatchRenovateBundle({}, { ...deps, execute }),
    ).resolves.toEqual({ outcome: "no-fresh-ranking" });
    expect(recover).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("GitHub publication checks", () => {
  test.each([3000, 3001])(
    "checks an at-cap listing against a reported count of %i",
    async (count) => {
      githubApi.list.mockResolvedValueOnce([{ number: PR.number }]);
      githubApi.listFiles.mockResolvedValueOnce(
        Array.from({ length: 3000 }, (_, index) => ({
          filename: index === 0 ? "bun.lock" : `path-${String(index)}`,
        })),
      );
      githubApi.get.mockResolvedValueOnce({ data: { changed_files: count } });
      const github = await createRenovateGitHub();

      if (count === 3000) {
        const paths = await github.openWorkPaths();
        expect(paths.size).toBe(2999);
        expect(paths.has("bun.lock")).toBe(false);
        expect(paths.has("path-2999")).toBe(true);
      } else {
        await expect(github.openWorkPaths()).rejects.toThrow(
          "incomplete changed-path listing",
        );
      }
    },
  );

  test("keeps a recovered PR when newer main does not overlap", async () => {
    mockMismatchedRecoveredPr();
    githubApi.get.mockReset();
    githubApi.update.mockClear();
    const github = await createRenovateGitHub();
    const acceptsBase = vi.fn(async () => true);
    await expect(
      github.createRecoveredPullRequest(
        plannedPublication(candidate("alpha")),
        acceptsBase,
      ),
    ).resolves.toMatchObject({ state: "open", baseAccepted: true });
    expect(acceptsBase).toHaveBeenCalledWith(SKEWED);
    expect(githubApi.update).not.toHaveBeenCalled();
  });

  const comparison = {
    status: "ahead",
    merge_base_commit: { sha: MAIN },
    files: [{ filename: "new.ts", previous_filename: "old.ts" }],
  };
  test("lists both sides of a rename on main", async () => {
    githubApi.compare.mockResolvedValueOnce({ data: comparison });
    const github = await createRenovateGitHub();
    await expect(github.mainChangesSince(MAIN, SKEWED)).resolves.toEqual({
      paths: new Set(["new.ts", "old.ts"]),
    });
    expect(githubApi.compare).toHaveBeenCalledWith(
      expect.objectContaining({ basehead: `${MAIN}...${SKEWED}` }),
    );
  });

  test.each([
    ["diverged main", { ...comparison, status: "diverged" }],
    ["rewound main", { ...comparison, status: "behind" }],
    [
      "another merge base",
      { ...comparison, merge_base_commit: { sha: SKEWED } },
    ],
    ["missing files", { ...comparison, files: undefined }],
    [
      "a capped file list",
      {
        ...comparison,
        files: Array.from({ length: 300 }, (_, index) => ({
          filename: String(index),
        })),
      },
    ],
  ])("does not accept a comparison with %s", async (_label, data) => {
    githubApi.compare.mockResolvedValueOnce({ data });
    const github = await createRenovateGitHub();
    await expect(github.mainChangesSince(MAIN, SKEWED)).resolves.toEqual({
      reason: expect.any(String),
    });
  });

  test.each([
    ["the same conflicted head", { sha: HEAD, mergeable: false }, HEAD, true],
    ["a new head", { sha: SKEWED, mergeable: false }, HEAD, false],
    ["a resolved conflict", { sha: HEAD, mergeable: true }, HEAD, false],
    [
      "a head pushed during the close",
      { sha: HEAD, mergeable: false },
      SKEWED,
      false,
    ],
  ])(
    "closes a conflicted PR only on %s",
    async (_label, { sha, mergeable }, closedSha, expected) => {
      githubApi.get.mockReset().mockResolvedValueOnce({
        data: { state: "open", head: { sha }, mergeable },
      });
      githubApi.update
        .mockReset()
        .mockResolvedValue({ data: { head: { sha: closedSha } } });
      githubApi.comment.mockClear();
      const github = await createRenovateGitHub();
      await expect(
        github.closeConflictedPullRequest(PR.number, HEAD),
      ).resolves.toBe(expected);
      expect(githubApi.comment).toHaveBeenCalledTimes(expected ? 1 : 0);
      if (closedSha === SKEWED)
        expect(githubApi.update).toHaveBeenLastCalledWith(
          expect.objectContaining({ state: "open" }),
        );
    },
  );

  test("does not reserve the files of a failed bundle", async () => {
    githubApi.list.mockResolvedValueOnce([{ number: PR.number }]);
    githubApi.listFiles.mockClear();
    const github = await createRenovateGitHub();
    await expect(github.openWorkPaths(new Set([PR.number]))).resolves.toEqual(
      new Set(),
    );
    expect(githubApi.listFiles).not.toHaveBeenCalled();
  });

  test("does not accept a failed comparison", async () => {
    githubApi.compare.mockRejectedValueOnce(new Error("HTTP 502"));
    const github = await createRenovateGitHub();
    await expect(github.mainChangesSince(MAIN, SKEWED)).resolves.toEqual({
      reason: "The GitHub comparison failed.",
    });
  });

  test("closes only the PR it just created when that PR's refs fail readback", async () => {
    mockMismatchedRecoveredPr();
    githubApi.update.mockResolvedValueOnce({ data: { state: "closed" } });
    const github = await createRenovateGitHub();

    await expect(
      github.createRecoveredPullRequest(
        plannedPublication(candidate("alpha")),
        async () => false,
      ),
    ).resolves.toMatchObject({
      state: "closed",
      closedUnverified: true,
      baseSha: SKEWED,
    });
    expect(githubApi.update).toHaveBeenCalledWith(
      expect.objectContaining({ pull_number: PR.number, state: "closed" }),
    );
  });

  test("preserves a created PR whose head moved before cleanup readback", async () => {
    mockMismatchedRecoveredPr(SKEWED);
    githubApi.update.mockClear();
    const github = await createRenovateGitHub();

    const observed = await github.createRecoveredPullRequest(
      plannedPublication(candidate("alpha")),
      async () => false,
    );

    expect(observed.state).toBe("open");
    expect(observed.closedUnverified).toBeUndefined();
    expect(githubApi.update).not.toHaveBeenCalled();
  });

  test("returns the mismatched creation receipt if cleanup is unconfirmed", async () => {
    mockMismatchedRecoveredPr();
    githubApi.update.mockRejectedValueOnce(new Error("Closure response lost"));
    const github = await createRenovateGitHub();

    const observed = await github.createRecoveredPullRequest(
      plannedPublication(candidate("alpha")),
      async () => false,
    );

    expect(observed).toMatchObject({
      number: PR.number,
      baseSha: SKEWED,
      state: "open",
    });
    expect(observed.closedUnverified).toBeUndefined();
  });
});

describe("Merge queue updates", () => {
  const queueUpdate = {
    author: { login: "shepherdjerred-merge[bot]" },
    commit: { verification: { verified: true } },
    parents: [{ sha: HEAD }, { sha: MAIN }],
  };
  test.each([
    ["the merge App's signed merge of main", queueUpdate, true],
    ["a person's merge", { ...queueUpdate, author: { login: "a" } }, false],
    [
      "an unsigned imitation",
      { ...queueUpdate, commit: { verification: { verified: false } } },
      false,
    ],
    [
      "a merge into another head",
      { ...queueUpdate, parents: [{ sha: SKEWED }, { sha: MAIN }] },
      false,
    ],
    ["a plain commit", { ...queueUpdate, parents: [{ sha: HEAD }] }, false],
    [
      "an octopus merge",
      { ...queueUpdate, parents: [...queueUpdate.parents, { sha: SKEWED }] },
      false,
    ],
    ["a merge of a commit outside main", queueUpdate, false, "diverged"],
    ["a merge of a commit ahead of main", queueUpdate, false, "behind"],
  ])("recognizes %s as a queue update", async (...row) => {
    const [, data, expected, status = "ahead"] = row;
    githubApi.getCommit.mockResolvedValueOnce({ data });
    githubApi.compare.mockReset().mockResolvedValue({ data: { status } });
    const github = await createRenovateGitHub();
    await expect(github.isMergeQueueUpdate(HEAD, SKEWED)).resolves.toBe(
      expected,
    );
  });
});
