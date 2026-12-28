import { beforeEach, describe, expect, test, vi } from "vitest";
import type { FlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import type { FetchLike } from "#src/http.ts";

const { flagGetter, flagFactory } = vi.hoisted(() => {
  const getter = vi.fn<FlagConfigSource["get"]>();
  return {
    flagGetter: getter,
    flagFactory: vi.fn(
      (options?: { onUnavailable?: (flag: string) => void }) => ({
        name: "flag" as const,
        get: async (
          names: { key: string; flag: string },
          context?: { targetingKey?: string },
        ) => {
          const result = await getter(names, context);
          if (result === undefined) {
            options?.onUnavailable?.(names.flag);
          }
          return result;
        },
      }),
    ),
  };
});

vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: flagFactory,
}));

import {
  supersedeMainConfig,
  supersedeMainEnabled,
} from "#src/supersede/supersede-main-config.ts";
import {
  cancelSupersededMain,
  cleanupSupersededMain,
  type SupersededMainLog,
} from "#src/supersede/superseded-main.ts";
import {
  hasStartedPublicationWorkflow,
  isImageWaiter,
  publicationWorkflowKeys,
} from "#src/supersede/publication.ts";
import { isMainPushSuperseded } from "#src/supersede/clients.ts";

function sha(num: number): string {
  return num.toString(16).padStart(40, "0");
}

type MockWorkflow = {
  readonly name: string;
  readonly state: string;
  readonly started?: number | null;
};

type MockPipeline = {
  readonly number: number;
  readonly commit: string;
  readonly ref: string;
  readonly branch: string;
  readonly event: string;
  readonly status: string;
  readonly created?: number | null;
  readonly workflows: readonly MockWorkflow[] | null;
};

function makeMainPipeline(
  number: number,
  status: string,
  workflows: readonly MockWorkflow[] = [{ name: "verify", state: status }],
  created?: number,
): MockPipeline {
  return {
    number,
    commit: sha(number),
    ref: "refs/heads/main",
    branch: "main",
    event: "push",
    status,
    ...(created === undefined ? {} : { created }),
    workflows,
  };
}

function createSupersedeHarness(options: {
  pipelines: readonly MockPipeline[];
  beforeList?: (status: string | null) => void;
  compareStatus?: (base: string, head: string) => string;
  onDetailRead?: (pipeline: MockPipeline, readCount: number) => MockPipeline;
  onCancel?: (number: number) => number;
}) {
  const canceledCalls: number[] = [];
  const detailReadCounts = new Map<number, number>();
  const compareCalls: string[] = [];
  const logs: SupersededMainLog[] = [];

  const woodpeckerFetch: FetchLike = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    const cancelMatch = /\/pipelines\/(\d+)\/cancel$/u.exec(url.pathname)?.[1];
    if (method === "POST" && cancelMatch !== undefined) {
      const num = Number(cancelMatch);
      canceledCalls.push(num);
      const status = options.onCancel?.(num) ?? 204;
      return Promise.resolve(new Response(null, { status }));
    }
    const detailMatch = /\/pipelines\/(\d+)$/u.exec(url.pathname)?.[1];
    if (detailMatch !== undefined) {
      const num = Number(detailMatch);
      const found = options.pipelines.find((entry) => entry.number === num);
      if (found === undefined) {
        throw new Error(`Unexpected detail request for #${String(num)}`);
      }
      const nextCount = (detailReadCounts.get(num) ?? 0) + 1;
      detailReadCounts.set(num, nextCount);
      return Promise.resolve(
        Response.json(options.onDetailRead?.(found, nextCount) ?? found),
      );
    }
    const statusFilter = url.searchParams.get("status");
    options.beforeList?.(statusFilter);
    return Promise.resolve(
      Response.json(
        options.pipelines.filter(
          (entry) => statusFilter === null || entry.status === statusFilter,
        ),
      ),
    );
  };

  const githubFetch: FetchLike = (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const match = /\/compare\/([a-f0-9]{40})\.\.\.([a-f0-9]{40})$/u.exec(
      url.pathname,
    );
    if (match?.[1] === undefined || match[2] === undefined) {
      return Promise.resolve(new Response("bad url", { status: 400 }));
    }
    compareCalls.push(`${match[1].slice(-4)}...${match[2].slice(-4)}`);
    const status = options.compareStatus?.(match[1], match[2]) ?? "ahead";
    return Promise.resolve(Response.json({ status }));
  };

  return {
    canceledCalls,
    compareCalls,
    logs,
    run: (
      currentNumber: number,
      currentCommit = sha(currentNumber),
      currentCreated?: number,
      onRecentCreated?: () => void,
    ) =>
      cancelSupersededMain({
        repoId: 1,
        defaultBranch: "main",
        current: {
          number: currentNumber,
          commit: currentCommit,
          branch: "main",
          event: "push",
          ...(currentCreated === undefined ? {} : { created: currentCreated }),
        },
        woodpecker: {
          baseUrl: "https://woodpecker.example.com",
          token: "wp-token",
          fetchImpl: woodpeckerFetch,
        },
        github: {
          repo: "shepherdjerred/monorepo",
          token: "gh-token",
          fetchImpl: githubFetch,
        },
        log: (entry) => {
          logs.push(entry);
        },
        ...(onRecentCreated === undefined ? {} : { onRecentCreated }),
      }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  flagGetter.mockReset();
});

describe("pre-publication push main supersession", () => {
  test("derives publication workflow keys directly from buildPipelineSteps", () => {
    const keys = publicationWorkflowKeys();
    for (const expected of [
      "images",
      "helm-push",
      "delivery-publish",
      "ci-images-register",
      "ci-base-refresh",
      "ci-playwright-refresh",
      "tofu-archives",
      "npm-package-archives",
      "sites",
      "scout-site-archives",
      "release-please",
      "publish",
    ]) {
      expect(keys.has(expected), expected).toBe(true);
    }
    for (const gate of [
      "verify",
      "trivy",
      "semgrep",
      "playwright-e2e",
      "alert-dashboard-sqlite",
      "resume-build",
      "tofu-validate",
      "pr-dryrun",
    ]) {
      expect(keys.has(gate), gate).toBe(false);
    }
    expect(
      hasStartedPublicationWorkflow([
        { name: "verify", state: "running", started: 1000 },
        { name: "playwright-e2e", state: "running", started: 1000 },
        { name: "images", state: "pending", started: 0 },
      ]),
    ).toBe(false);
    expect(
      hasStartedPublicationWorkflow([
        { name: "verify", state: "success", started: 1000 },
        { name: "images", state: "running", started: 1200 },
      ]),
    ).toBe(true);
  });

  test("coalesces a 10-pipeline merge burst down to [oldestRunning, current]", async () => {
    const burst = [
      makeMainPipeline(91, "running", [
        { name: "verify", state: "running", started: 1000 },
        { name: "playwright-e2e", state: "success", started: 1000 },
        { name: "images", state: "pending", started: 0 },
      ]),
      makeMainPipeline(92, "running", [
        { name: "verify", state: "running", started: 1010 },
        { name: "images", state: "pending", started: 0 },
      ]),
      ...Array.from({ length: 7 }, (_, index) =>
        makeMainPipeline(93 + index, "pending", [
          { name: "verify", state: "pending", started: 0 },
          { name: "images", state: "pending", started: 0 },
        ]),
      ),
    ];

    const harness = createSupersedeHarness({ pipelines: burst });
    const result = await harness.run(100);

    expect(result).toEqual({
      component: "superseded-main",
      currentPipeline: 100,
      canceledPipelines: [92, 93, 94, 95, 96, 97, 98, 99],
      keptPipelines: [{ number: 91, reason: "oldest-running" }],
    });
    expect(harness.canceledCalls).toEqual([92, 93, 94, 95, 96, 97, 98, 99]);
    expect(harness.logs).toEqual([result]);
  });

  test("never cancels a pipeline that started images or delivery-publish", async () => {
    const pipelines = [
      makeMainPipeline(88, "running", [
        { name: "verify", state: "success", started: 900 },
        { name: "images", state: "running", started: 950 },
        { name: "delivery-publish", state: "pending", started: 0 },
      ]),
      makeMainPipeline(89, "running", [
        { name: "verify", state: "success", started: 910 },
        { name: "images", state: "success", started: 940 },
        { name: "delivery-publish", state: "running", started: 960 },
      ]),
      makeMainPipeline(90, "running", [
        { name: "verify", state: "running", started: 970 },
        { name: "images", state: "pending", started: 0 },
      ]),
      makeMainPipeline(91, "pending", [
        { name: "verify", state: "pending", started: 0 },
      ]),
    ];

    const harness = createSupersedeHarness({ pipelines });
    const result = await harness.run(92);

    expect(result.keptPipelines).toEqual([
      { number: 88, reason: "publishing" },
      { number: 89, reason: "publishing" },
    ]);
    expect(result.canceledPipelines).toEqual([90, 91]);
    expect(harness.canceledCalls).toEqual([90, 91]);
  });

  test("refuses to cancel on out-of-order behind or diverged webhook delivery (AI-92)", async () => {
    const pipelines = [
      makeMainPipeline(70, "running"),
      makeMainPipeline(71, "pending"),
      makeMainPipeline(72, "pending"),
    ];
    const harness = createSupersedeHarness({
      pipelines,
      compareStatus: (base) => (base === sha(71) ? "behind" : "diverged"),
    });

    const result = await harness.run(73);
    expect(result.canceledPipelines).toEqual([]);
    expect(result.keptPipelines).toEqual([
      { number: 70, reason: "oldest-running" },
      { number: 71, reason: "not-ahead" },
      { number: 72, reason: "not-ahead" },
    ]);
    expect(harness.canceledCalls).toEqual([]);
  });

  test("aborts cancellation if re-read sees images started right before POST /cancel", async () => {
    const pipelines = [
      makeMainPipeline(60, "running"),
      makeMainPipeline(61, "running", [
        { name: "verify", state: "running", started: 500 },
        { name: "images", state: "pending", started: 0 },
      ]),
    ];
    const harness = createSupersedeHarness({
      pipelines,
      onDetailRead: (pipeline, readCount) =>
        pipeline.number === 61 && readCount >= 2
          ? {
              ...pipeline,
              workflows: [
                { name: "verify", state: "success", started: 500 },
                { name: "images", state: "running", started: 550 },
              ],
            }
          : pipeline,
    });

    const result = await harness.run(62);
    expect(result.canceledPipelines).toEqual([]);
    expect(result.keptPipelines).toEqual([
      { number: 60, reason: "oldest-running" },
      { number: 61, reason: "publishing" },
    ]);
    expect(harness.canceledCalls).toEqual([]);
  });
});

/** Shaped like a main pipeline waiting for the `images` lock on 2026-12-25. */
function imagePipeline(
  number: number,
  overrides: Readonly<Record<string, string>> = {},
): MockPipeline {
  const finished = [
    "verify",
    "alert-dashboard-sqlite",
    "resume-build",
    "playwright-e2e",
    "playwright-apps-e2e",
    "playwright-media-e2e",
    "catalog-reconcile",
    "tofu-archives",
    "npm-package-archives",
    "release-please",
    "publish",
  ];
  const waiting = [
    "images",
    "image-os-vulnerability-scan",
    "helm-push",
    "scout-site-archives",
    "sites",
    "ci-images-register",
    "delivery-publish",
  ];
  const states = {
    ...Object.fromEntries(finished.map((name) => [name, "success"])),
    ...Object.fromEntries(waiting.map((name) => [name, "pending"])),
    ...overrides,
  };
  return makeMainPipeline(
    number,
    "running",
    Object.entries(states).map(([name, state]) => ({
      name,
      state,
      started: state === "pending" ? 0 : 1000,
    })),
  );
}

describe("image lock waiter supersession", () => {
  const holder = imagePipeline(31_043, { images: "running" });

  test("cancels every waiter behind the lock holder", async () => {
    const waiters = [31_048, 31_053, 31_068, 31_074, 31_084];
    const harness = createSupersedeHarness({
      pipelines: [holder, ...waiters.map((number) => imagePipeline(number))],
    });

    const result = await harness.run(31_090);

    expect(result.canceledPipelines).toEqual(waiters);
    expect(result.keptPipelines).toEqual([
      { number: 31_043, reason: "publishing" },
    ]);
  });

  test("keeps waiters when no run holds the lock", async () => {
    const harness = createSupersedeHarness({
      pipelines: [imagePipeline(31_048), imagePipeline(31_053)],
    });

    const result = await harness.run(31_090);

    expect(harness.canceledCalls).toEqual([]);
    expect(result.keptPipelines).toEqual([
      { number: 31_048, reason: "publishing" },
      { number: 31_053, reason: "publishing" },
    ]);
  });

  test("keeps a waiter with publication running or a failure", async () => {
    const harness = createSupersedeHarness({
      pipelines: [
        holder,
        imagePipeline(31_048, { publish: "running" }),
        imagePipeline(31_053, { "release-please": "running" }),
        imagePipeline(31_068, { "tofu-archives": "running" }),
        imagePipeline(31_074, { "playwright-e2e": "failure" }),
      ],
    });

    const result = await harness.run(31_090);

    expect(harness.canceledCalls).toEqual([]);
    expect(result.keptPipelines.map((entry) => entry.number)).toEqual([
      31_043, 31_048, 31_053, 31_068, 31_074,
    ]);
  });

  test("cancels a waiter whose browser suite is still running", async () => {
    const harness = createSupersedeHarness({
      pipelines: [
        holder,
        imagePipeline(31_048, { "playwright-e2e": "running" }),
      ],
    });

    const result = await harness.run(31_090);

    expect(result.canceledPipelines).toEqual([31_048]);
  });

  test("keeps a waiter whose images starts before the cancel", async () => {
    const harness = createSupersedeHarness({
      pipelines: [holder, imagePipeline(31_048)],
      onDetailRead: (pipeline, readCount) =>
        pipeline.number === 31_048 && readCount >= 2
          ? imagePipeline(31_048, { images: "running" })
          : pipeline,
    });

    const result = await harness.run(31_090);

    expect(harness.canceledCalls).toEqual([]);
    expect(result.keptPipelines).toContainEqual({
      number: 31_048,
      reason: "publishing",
    });
  });

  test("is not a waiter until verify passed", () => {
    expect(
      isImageWaiter([
        { name: "verify", state: "running", started: 1000 },
        { name: "images", state: "pending", started: 0 },
      ]),
    ).toBe(false);
  });
});

describe("rapid merge-train burst supersession", () => {
  test("cancels pre-publication oldestRunning within 120s rapid merge-train burst", async () => {
    const baseCreated = 1_790_000_000;
    const pipelines = [
      makeMainPipeline(
        201,
        "running",
        [
          { name: "verify", state: "running", started: baseCreated + 2 },
          { name: "images", state: "pending", started: 0 },
        ],
        baseCreated,
      ),
      makeMainPipeline(
        202,
        "running",
        [
          { name: "verify", state: "running", started: baseCreated + 22 },
          { name: "images", state: "pending", started: 0 },
        ],
        baseCreated + 20,
      ),
      makeMainPipeline(
        203,
        "pending",
        [{ name: "verify", state: "pending", started: 0 }],
        baseCreated + 40,
      ),
    ];

    const harness = createSupersedeHarness({ pipelines });
    const result = await harness.run(204, sha(204), baseCreated + 60);

    expect(result).toEqual({
      component: "superseded-main",
      currentPipeline: 204,
      canceledPipelines: [201, 202, 203],
      keptPipelines: [],
    });
    expect(harness.canceledCalls).toEqual([201, 202, 203]);

    // Boundary check: exactly 120s age is still within the rapid burst window.
    const first = pipelines[0];
    if (first === undefined) throw new Error("expected first pipeline");
    const boundary = createSupersedeHarness({ pipelines: [first] });
    const boundaryResult = await boundary.run(205, sha(205), baseCreated + 120);
    expect(boundaryResult.canceledPipelines).toEqual([201]);
    expect(boundaryResult.keptPipelines).toEqual([]);
  });

  test("handles Go null started/workflows fields, skips non-cancelable created records, and continues past per-candidate cancel errors", async () => {
    const baseCreated = 1_790_000_000;
    const pipelines: MockPipeline[] = [
      {
        number: 212,
        commit: sha(212),
        ref: "refs/heads/main",
        branch: "main",
        event: "push",
        status: "created",
        created: baseCreated - 99_999,
        workflows: null,
      },
      {
        number: 401,
        commit: sha(401),
        ref: "refs/heads/main",
        branch: "main",
        event: "push",
        status: "running",
        created: baseCreated,
        workflows: [
          { name: "verify", state: "running", started: baseCreated + 2 },
          { name: "images", state: "pending", started: null },
        ],
      },
      {
        number: 402,
        commit: sha(402),
        ref: "refs/heads/main",
        branch: "main",
        event: "push",
        status: "pending",
        created: baseCreated + 10,
        workflows: null,
      },
    ];
    const harness = createSupersedeHarness({ pipelines });
    const result = await harness.run(403, sha(403), baseCreated + 25);
    expect(result.canceledPipelines).toEqual([401, 402]);
    expect(result.keptPipelines).toEqual([]);

    // One candidate returning HTTP 400 on /cancel does not abort later candidates.
    const partial = createSupersedeHarness({
      pipelines: [
        makeMainPipeline(410, "pending", [], baseCreated),
        makeMainPipeline(411, "pending", [], baseCreated + 5),
      ],
      onCancel: (num) => (num === 410 ? 400 : 200),
    });
    const partialResult = await partial.run(412, sha(412), baseCreated + 15);
    expect(partialResult.canceledPipelines).toEqual([411]);
  });

  test("still protects >120s-old running pipelines, publishing pipelines, and non-ahead bursts", async () => {
    const baseCreated = 1_790_000_000;

    // 121s old running pipeline is protected as oldest-running.
    const aged = createSupersedeHarness({
      pipelines: [
        makeMainPipeline(
          301,
          "running",
          [
            { name: "verify", state: "running", started: baseCreated + 2 },
            { name: "images", state: "pending", started: 0 },
          ],
          baseCreated,
        ),
        makeMainPipeline(
          302,
          "running",
          [
            { name: "verify", state: "running", started: baseCreated + 100 },
            { name: "images", state: "pending", started: 0 },
          ],
          baseCreated + 100,
        ),
      ],
    });
    const agedResult = await aged.run(303, sha(303), baseCreated + 121);
    expect(agedResult.keptPipelines).toEqual([
      { number: 301, reason: "oldest-running" },
    ]);
    expect(agedResult.canceledPipelines).toEqual([302]);

    // Publishing pipeline within 120s is still never canceled.
    const publishing = createSupersedeHarness({
      pipelines: [
        makeMainPipeline(
          310,
          "running",
          [
            { name: "verify", state: "success", started: baseCreated + 2 },
            { name: "images", state: "running", started: baseCreated + 30 },
          ],
          baseCreated,
        ),
      ],
    });
    const publishingResult = await publishing.run(
      311,
      sha(311),
      baseCreated + 45,
    );
    expect(publishingResult.keptPipelines).toEqual([
      { number: 310, reason: "publishing" },
    ]);
    expect(publishingResult.canceledPipelines).toEqual([]);

    // Rapid burst still requires current to be strictly ahead of oldestRunning.
    const notAhead = createSupersedeHarness({
      pipelines: [
        makeMainPipeline(
          320,
          "running",
          [{ name: "verify", state: "running", started: baseCreated + 2 }],
          baseCreated,
        ),
      ],
      compareStatus: () => "behind",
    });
    const notAheadResult = await notAhead.run(321, sha(321), baseCreated + 20);
    expect(notAheadResult.keptPipelines).toEqual([
      { number: 320, reason: "not-ahead" },
    ]);
    expect(notAheadResult.canceledPipelines).toEqual([]);
  });
});

describe("supersedeMainConfig fail-safe behavior", () => {
  test("flag false and unavailable flag snapshots fail safe without canceling", async () => {
    flagGetter.mockResolvedValue({ value: true });
    expect(await supersedeMainConfig()).toMatchObject({
      value: true,
      source: "flag",
    });
    expect(await supersedeMainEnabled()).toBe(true);

    flagGetter.mockResolvedValue({ value: false });
    expect(await supersedeMainConfig()).toMatchObject({
      value: false,
      source: "flag",
    });
    expect(await supersedeMainEnabled()).toBe(false);

    // Stale/absent snapshot triggers onUnavailable -> fail safe to false.
    flagGetter.mockResolvedValue(undefined);
    expect(await supersedeMainConfig()).toMatchObject({ value: false });
    expect(await supersedeMainEnabled()).toBe(false);

    // Flag transport error triggers onSourceError -> fail safe to false.
    flagGetter.mockRejectedValue(new Error("Flags 503"));
    expect(await supersedeMainConfig()).toMatchObject({ value: false });
    expect(await supersedeMainEnabled()).toBe(false);

    // Invalid non-boolean flag value is caught by supersedeMainEnabled -> false.
    flagGetter.mockResolvedValue({ value: "not-a-boolean" });
    await expect(supersedeMainConfig()).rejects.toThrow();
    expect(await supersedeMainEnabled()).toBe(false);

    const cancelSpy = vi.fn(() => Promise.resolve());
    await cleanupSupersededMain({
      repoId: 1,
      defaultBranch: "main",
      pipeline: {
        number: 10,
        created: 0,
        commit: sha(10),
        branch: "main",
        event: "push",
        ref: "refs/heads/main",
        refspec: "",
        forge_url: "https://github.com/shepherdjerred/monorepo/commit/0",
        author: "shepherdjerred",
        sender: "shepherdjerred",
        pr_draft: false,
        from_fork: false,
        reviewed: 0,
        reviewed_by: "",
        event_reason: null,
        changed_files: [],
        variables: {},
      },
      enabled: () => Promise.resolve(false),
      cancel: cancelSpy,
    });
    expect(cancelSpy).not.toHaveBeenCalled();
  });
});

describe("main push supersession skip and delayed follow-up", () => {
  test("finds a pending push that starts between the two active scans", async () => {
    const pipelines = [makeMainPipeline(501, "pending", [], 100)];
    let scans = 0;
    const harness = createSupersedeHarness({
      pipelines,
      beforeList: () => {
        if (++scans === 2)
          pipelines[0] = makeMainPipeline(501, "running", [], 100);
      },
    });
    await harness.run(502, sha(502), 106);
    expect(harness.canceledCalls).toEqual([501]);
    expect(harness.compareCalls).toHaveLength(1);
  });

  test.each(["pending", "running"])(
    "rechecks an unseen sibling that becomes %s after both active scans",
    async (status) => {
      const pipelines = [
        makeMainPipeline(
          32_391,
          "running",
          [{ name: "images", state: "running", started: 80 }],
          70,
        ),
        makeMainPipeline(32_399, "created", [], 100),
      ];
      const followUp = vi.fn();
      const scans: (string | null)[] = [];
      const harness = createSupersedeHarness({
        pipelines,
        beforeList: (filter) => {
          scans.push(filter);
          if (scans.length === 3)
            pipelines[1] = makeMainPipeline(32_399, status, [], 100);
        },
      });
      await harness.run(32_400, sha(32_400), 106, followUp);
      expect(followUp).toHaveBeenCalledTimes(1);
      expect(harness.canceledCalls).toEqual([]);
      const result = await harness.run(32_400, sha(32_400), 106);
      expect(harness.canceledCalls).toEqual([32_399]);
      expect(harness.compareCalls).toHaveLength(1);
      expect(result.keptPipelines).toEqual([
        { number: 32_391, reason: "publishing" },
      ]);
      expect(scans).toEqual(["pending", "running", null, "pending", "running"]);
    },
  );

  test("seen, terminal, unrelated or newer pushes do not schedule another scan", async () => {
    const followUp = vi.fn();
    const harness = createSupersedeHarness({
      pipelines: [
        makeMainPipeline(501, "running", [], 100),
        makeMainPipeline(500, "success", [], 100),
        {
          ...makeMainPipeline(499, "created", [], 100),
          ref: "refs/heads/other",
        },
        makeMainPipeline(503, "created", [], 106),
      ],
    });
    await harness.run(502, sha(502), 106, followUp);
    expect(harness.canceledCalls).toEqual([501]);
    expect(followUp).not.toHaveBeenCalled();
  });

  test("triggers onRecentCreated only for recent (<120s) compiling created siblings, not zombies", async () => {
    const baseCreated = 1_790_000_000;
    const recentTriggered = vi.fn();
    const recentCreatedHarness = createSupersedeHarness({
      pipelines: [
        {
          number: 501,
          commit: sha(501),
          ref: "refs/heads/main",
          branch: "main",
          event: "push",
          status: "created",
          created: baseCreated + 10,
          workflows: null,
        },
      ],
    });
    await recentCreatedHarness.run(
      502,
      sha(502),
      baseCreated + 25,
      recentTriggered,
    );
    expect(recentTriggered).toHaveBeenCalledTimes(1);

    const zombieTriggered = vi.fn();
    const zombieOnlyHarness = createSupersedeHarness({
      pipelines: [
        {
          number: 212,
          commit: sha(212),
          ref: "refs/heads/main",
          branch: "main",
          event: "push",
          status: "created",
          created: baseCreated - 99_999,
          workflows: null,
        },
      ],
    });
    await zombieOnlyHarness.run(
      503,
      sha(503),
      baseCreated + 25,
      zombieTriggered,
    );
    expect(zombieTriggered).not.toHaveBeenCalled();
  });

  test("isMainPushSuperseded detects when default branch tip is strictly ahead and fails open otherwise", async () => {
    const tipSha = sha(999);
    const makeFetch =
      (refStatus: number, compareStatus: string): FetchLike =>
      (input) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.includes("/git/ref/heads/main")) {
          return Promise.resolve(
            Response.json({ object: { sha: tipSha } }, { status: refStatus }),
          );
        }
        return Promise.resolve(Response.json({ status: compareStatus }));
      };
    const pushPipeline = {
      event: "push",
      branch: "main",
      ref: "refs/heads/main",
      commit: sha(998),
    };
    expect(
      await isMainPushSuperseded(
        {
          repo: "shepherdjerred/monorepo",
          token: "gh-token",
          fetchImpl: makeFetch(200, "ahead"),
        },
        pushPipeline,
        "main",
      ),
    ).toBe(tipSha);
    expect(
      await isMainPushSuperseded(
        {
          repo: "shepherdjerred/monorepo",
          token: "gh-token",
          fetchImpl: makeFetch(200, "ahead"),
        },
        { ...pushPipeline, commit: tipSha },
        "main",
      ),
    ).toBeNull();
    expect(
      await isMainPushSuperseded(
        {
          repo: "shepherdjerred/monorepo",
          token: "gh-token",
          fetchImpl: makeFetch(200, "diverged"),
        },
        pushPipeline,
        "main",
      ),
    ).toBeNull();
    expect(
      await isMainPushSuperseded(
        {
          repo: "shepherdjerred/monorepo",
          token: "gh-token",
          fetchImpl: makeFetch(500, "ahead"),
        },
        pushPipeline,
        "main",
      ),
    ).toBeNull();
  });
});
