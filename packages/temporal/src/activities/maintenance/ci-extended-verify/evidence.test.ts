import { styleText } from "node:util";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type * as MaintenanceClient from "#activities/maintenance/ci-maintenance-client.ts";
import {
  ciExtendedVerifyEvidenceActivities,
  lastLogLines,
  parseTurboSummary,
  workflowFinding,
} from "./evidence.ts";

const mocks = vi.hoisted(() => ({
  api: vi.fn<typeof MaintenanceClient.maintenanceApi>(),
  log: vi.fn<typeof MaintenanceClient.maintenanceStepLog>(),
  compare: vi.fn(),
  listCommits: vi.fn(),
}));
vi.mock(
  "#activities/maintenance/ci-maintenance-client.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof MaintenanceClient>()),
    maintenanceApi: mocks.api,
    maintenanceStepLog: mocks.log,
    maintenanceGithub: () =>
      Promise.resolve({
        rest: {
          repos: {
            compareCommitsWithBasehead: mocks.compare,
            listCommits: mocks.listCommits,
          },
        },
      }),
  }),
);

// The tail of pipeline 26758's verify-extended log (step PID 17).
const RED_TAIL = [
  "@shepherdjerred/temporal#test:extended:  ERROR  command (/woodpecker/src/github.com/shepherdjerred/monorepo/packages/temporal) bun run test:extended exited (1)",
  "",
  "  Tasks:    108 successful, 111 total",
  " Cached:    90 cached, 111 total",
  "   Time:    23m38.521s ",
  "Summary:    /woodpecker/src/github.com/shepherdjerred/monorepo/.turbo/runs/3NYSh1bKWzelOf4x36hE1USUoo7.json",
  " Failed:    @scout-for-lol/backend#test:extended:db, @shepherdjerred/media#test:extended, @shepherdjerred/temporal#test:extended",
  "",
  " ERROR  run failed: command  exited (1)",
  'error: script "verify:extended" exited with code 1',
];
// The tail of pipeline 24218's verify-extended log: killed at 270 minutes.
const KILLED_TAIL = [
  "   • Running test:extended in 124 packages",
  "   • Remote caching enabled",
  "",
];

test("turbo's summary yields every failed task and the task total", () => {
  expect(parseTurboSummary(RED_TAIL)).toEqual({
    failedTasks: [
      "@scout-for-lol/backend#test:extended:db",
      "@shepherdjerred/media#test:extended",
      "@shepherdjerred/temporal#test:extended",
    ],
    totalTasks: 111,
  });
  expect(parseTurboSummary(KILLED_TAIL)).toBeNull();
});

test("a coverage drop after a green turbo run names its workspaces", () => {
  // The tail scripts/verify-coverage.ts prints; its own test pins the last line.
  const log = [
    "  Tasks:    237 successful, 237 total",
    "coverage: webring: coverage fell more than 0.5 points below its baseline: lines 80.00% (baseline 89.3), functions 100.00% (baseline 100.0)",
    " Failed:    @scout-for-lol/backend#coverage-ratchet, webring#coverage-ratchet",
  ];
  expect(
    workflowFinding(
      "verify-coverage-nightly",
      "failure",
      { state: "failure" },
      log,
    ),
  ).toMatchObject({
    finished: true,
    failedTasks: [
      "@scout-for-lol/backend#coverage-ratchet",
      "webring#coverage-ratchet",
    ],
  });
});

test("a workflow killed before turbo's summary did not finish; one with failed tasks did", () => {
  expect(
    workflowFinding(
      "verify-extended",
      "failure",
      { state: "failure" },
      RED_TAIL,
    ),
  ).toMatchObject({
    finished: true,
    totalTasks: 111,
    detail: "3 of 111 tasks failed",
  });
  expect(
    workflowFinding("verify-extended", "killed", { state: "killed" }, null),
  ).toEqual({
    name: "verify-extended",
    state: "killed",
    failedTasks: [],
    totalTasks: null,
    finished: false,
    detail: "did not finish (no turbo summary; step state killed)",
  });
  expect(
    workflowFinding("paper-smoke-nightly", "failure", { state: "failure" }, [
      "smoke failed",
    ]),
  ).toMatchObject({
    finished: true,
    detail: "step ended failure without a failed turbo task",
    lastLines: ["smoke failed"],
  });
  expect(
    workflowFinding("verify-browser-coverage-nightly", null, null, null),
  ).toMatchObject({
    state: "missing",
    finished: true,
    detail: "no verify-browser-coverage-nightly workflow ran",
  });
});

test("a quoted log is short, plain and without blank lines", () => {
  const lines = Array.from(
    { length: 12 },
    (_, index) => `line ${index.toString()}`,
  );
  expect(
    lastLogLines([
      ...lines,
      "",
      `${styleText("red", "error: boom", { validateStream: false })}  `,
      "  ",
    ]),
  ).toEqual([...lines.slice(-9), "error: boom"]);
  expect(lastLogLines(["x".repeat(500)])[0]).toHaveLength(200);
});

const SOURCE = "f".repeat(40);
const PREVIOUS = "e".repeat(40);
const GREEN = "d".repeat(40);
const workflow = (name: string, state: string, id: number) => ({
  name,
  state,
  children: [
    { id: id - 1, name: "clone", type: "clone", state: "success", started: 1 },
    { id, name, type: "commands", state, started: 2 },
  ],
});
const night = (
  number: number,
  status: string,
  source: string,
  workflows: unknown[],
) => ({
  number,
  commit: "0".repeat(40),
  status,
  event: "manual",
  branch: "main",
  ref: "refs/heads/main",
  message: `MANUAL: ci-extended-verify/request-${number.toString()} @ main`,
  created: Date.parse("2026-12-16T10:00:13Z") / 1000,
  variables: { CI_EXTENDED_SOURCE: source },
  workflows,
});
const ALL_GREEN = [
  workflow("verify-extended", "success", 11),
  workflow("paper-smoke-nightly", "success", 12),
  workflow("verify-coverage-nightly", "success", 13),
  workflow("verify-browser-coverage-nightly", "success", 14),
  workflow("scout-design-audit-nightly", "success", 15),
];

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  vi.stubEnv("WOODPECKER_URL", "https://woodpecker.sjer.red");
  vi.stubEnv("WOODPECKER_REPO_ID", "1");
});
afterEach(() => vi.unstubAllEnvs());

test("a red night's evidence reads failed tasks, the previous and last green nights, and the commits since each", async () => {
  const pipelines = new Map<string, unknown>([
    [
      "/300",
      night(300, "failure", SOURCE, [
        workflow("verify-extended", "failure", 21),
        workflow("paper-smoke-nightly", "success", 22),
        workflow("verify-coverage-nightly", "success", 23),
        workflow("verify-browser-coverage-nightly", "success", 24),
        workflow("scout-design-audit-nightly", "success", 25),
      ]),
    ],
    ["/250", night(250, "failure", PREVIOUS, ALL_GREEN)],
    // A superseded success ran no verification and is not a green night.
    [
      "/240",
      night(240, "success", "c".repeat(40), [
        { name: "extended-superseded", state: "success", children: [] },
      ]),
    ],
    // A success that lacks a required workflow is not green by the Workflow's definition.
    [
      "/245",
      night(245, "success", "b".repeat(40), [
        workflow("verify-extended", "success", 31),
      ]),
    ],
    ["/200", night(200, "success", GREEN, ALL_GREEN)],
  ]);
  mocks.api.mockImplementation((path: string) => {
    if (path.startsWith("?"))
      return Promise.resolve(
        [301, 300, 260, 250, 245, 240, 230, 200].map((number) => ({
          ...night(
            number,
            [250, 300].includes(number) ? "failure" : "success",
            SOURCE,
            [],
          ),
          message:
            number === 260 || number === 230
              ? "MANUAL: ci-maintenance/canary @ main"
              : `ci-extended-verify/request-${number.toString()}`,
        })),
      );
    const pipeline = pipelines.get(path);
    if (pipeline === undefined) throw new Error(`Unexpected read ${path}`);
    return Promise.resolve(pipeline);
  });
  mocks.log.mockResolvedValue(RED_TAIL);
  mocks.compare.mockImplementation(({ basehead }: { basehead: string }) =>
    Promise.resolve({
      data: {
        total_commits: basehead.startsWith(GREEN) ? 444 : 2,
        html_url: `https://github.com/shepherdjerred/monorepo/compare/${basehead}`,
      },
    }),
  );
  mocks.listCommits.mockImplementation((request: { per_page: number }) =>
    Promise.resolve({
      data: Array.from({ length: request.per_page }, (_, index) => ({
        sha: index.toString().repeat(40).slice(0, 40),
        commit: {
          message: `feat: change ${index.toString()} (#${index.toString()})\n\nbody`,
        },
      })),
    }),
  );

  const evidence =
    await ciExtendedVerifyEvidenceActivities.collectExtendedVerifyEvidence({
      pipeline: 300,
      green: false,
    });

  expect(mocks.log).toHaveBeenCalledWith(300, 21);
  expect(evidence.night).toEqual({
    pipeline: 300,
    url: "https://woodpecker.sjer.red/repos/1/pipeline/300",
    source: SOURCE,
    night: "2026-12-16",
    status: "failure",
  });
  expect(evidence.findings).toEqual([
    expect.objectContaining({
      name: "verify-extended",
      failedTasks: expect.arrayContaining([
        "@scout-for-lol/backend#test:extended:db",
      ]),
    }),
  ]);
  expect(evidence.previousNight).toMatchObject({
    pipeline: 250,
    source: PREVIOUS,
  });
  expect(evidence.lastGreen).toMatchObject({ pipeline: 200, source: GREEN });
  expect(evidence.sinceLastGreen).toMatchObject({
    base: GREEN,
    head: SOURCE,
    total: 444,
  });
  expect(evidence.sinceLastGreen?.commits).toHaveLength(40);
  expect(evidence.sinceLastGreen?.commits[0]?.subject).toBe(
    "feat: change 0 (#0)",
  );
  expect(evidence.sincePreviousNight).toMatchObject({ total: 2 });
  expect(evidence.sincePreviousNight?.commits).toHaveLength(2);
});

test("a failed checkout is named, and so is a workflow outside the required list", async () => {
  const pipeline = night(300, "failure", SOURCE, [
    ...ALL_GREEN.slice(1),
    {
      name: "verify-extended",
      state: "failure",
      children: [
        { id: 40, name: "clone", type: "clone", state: "failure" },
        {
          id: 41,
          name: "verify-extended",
          type: "commands",
          state: "skipped",
        },
      ],
    },
    workflow("playwright-e2e", "failure", 51),
  ]);
  mocks.api.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith("?") ? [] : pipeline),
  );
  mocks.log.mockImplementation((_, step) =>
    Promise.resolve(step === 40 ? ["fatal: early EOF"] : RED_TAIL),
  );
  const { findings } =
    await ciExtendedVerifyEvidenceActivities.collectExtendedVerifyEvidence({
      pipeline: 300,
      green: false,
    });
  expect(findings).toEqual([
    {
      name: "verify-extended",
      state: "failure",
      failedTasks: [],
      totalTasks: null,
      finished: true,
      detail: "step clone ended failure before verify-extended could start",
      lastLines: ["fatal: early EOF"],
    },
    expect.objectContaining({
      name: "playwright-e2e",
      detail: "3 of 111 tasks failed",
    }),
  ]);
});

test("a green night reads no logs and no history", async () => {
  mocks.api.mockResolvedValue(night(300, "success", SOURCE, ALL_GREEN));
  const evidence =
    await ciExtendedVerifyEvidenceActivities.collectExtendedVerifyEvidence({
      pipeline: 300,
      green: true,
    });
  expect(evidence).toMatchObject({
    findings: [],
    lastGreen: null,
    sinceLastGreen: null,
  });
  expect(mocks.api).toHaveBeenCalledTimes(1);
  expect(mocks.log).not.toHaveBeenCalled();
});

test("a pipeline that is not a nightly run, or carries no source, is refused", async () => {
  mocks.api.mockResolvedValue({
    ...night(300, "failure", SOURCE, ALL_GREEN),
    message: "MANUAL: ci-maintenance/x @ main",
  });
  await expect(
    ciExtendedVerifyEvidenceActivities.collectExtendedVerifyEvidence({
      pipeline: 300,
      green: false,
    }),
  ).rejects.toThrow("not a nightly extended verify run");
  mocks.api.mockResolvedValue({
    ...night(300, "failure", SOURCE, ALL_GREEN),
    variables: {},
  });
  await expect(
    ciExtendedVerifyEvidenceActivities.collectExtendedVerifyEvidence({
      pipeline: 300,
      green: false,
    }),
  ).rejects.toThrow("carries no CI_EXTENDED_SOURCE");
});
