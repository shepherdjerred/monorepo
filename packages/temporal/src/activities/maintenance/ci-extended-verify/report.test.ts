import { afterEach, describe, expect, test, vi } from "vitest";
import {
  NIGHTLY_RED_OWNER,
  type ExtendedVerifyEvidence,
  type ExtendedVerifyNightReport,
} from "#shared/ci-extended-verify.ts";
import {
  ciExtendedVerifyReportActivities,
  reportNightToTracker,
} from "./report.ts";
import {
  nightMarker,
  reportedNights,
  streakClosingBody,
  streakCommentBody,
  streakIssueBody,
  streakIssueTitle,
} from "./report-format.ts";
import { NIGHT_26758 } from "./fixtures/night-26758.ts";
import {
  ADOPTED_AI_1730,
  fakeStreakTracker,
} from "./fixtures/fake-streak-tracker.ts";

vi.mock("@temporalio/activity", () => ({
  activityInfo: () => ({ workflowExecution: { runId: "nightly-run" } }),
}));

const red = (
  evidence: ExtendedVerifyEvidence = NIGHT_26758,
): ExtendedVerifyNightReport => ({ verdict: "red", deadline: null, evidence });
const nextNight = (pipeline: number, status = "failure") => ({
  ...NIGHT_26758,
  night: { ...NIGHT_26758.night, pipeline, status, night: "2026-12-17" },
  previousNight: NIGHT_26758.night,
});
const EIGHT_TASKS = [
  ...(NIGHT_26758.findings[0]?.failedTasks ?? []),
  ...(NIGHT_26758.findings[1]?.failedTasks ?? []),
];

describe("report formatting", () => {
  test("the first red night's issue names every failed task and the commits since the last green night", () => {
    const body = streakIssueBody(red());
    expect(streakIssueTitle(red())).toBe(
      "Nightly extended CI is red since 2026-12-16",
    );
    expect(EIGHT_TASKS).toHaveLength(8);
    for (const task of EIGHT_TASKS) expect(body).toContain(`\`${task}\``);
    expect(body).toContain("8 failed tasks:");
    expect(body).toContain(
      "- **verify-extended** (failure): 3 of 111 tasks failed",
    );
    expect(body).toContain(
      "Last green night: pipeline [23344](https://woodpecker.sjer.red/repos/1/pipeline/23344) on 2026-12-07 at `0099774e8684`.",
    );
    expect(body).toContain(
      "444 commits ([compare](https://github.com/shepherdjerred/monorepo/compare/0099774e8684a1d071e345e5d54b66501703129d...f7eaa46b7eb16765328af75b0e8a8be0aa246db2)), newest first:",
    );
    expect(body).toContain(
      "- `f7eaa46b7eb1` fix(homelab): remediate cluster health alerts, backup lag, NVMe writes, and B2 retention (#6348)",
    );
    expect(body).toContain("- and 404 older commits");
    expect(body.endsWith(nightMarker(26_758, "red"))).toBe(true);
  });

  test("a failure without a failed task quotes the step's last output", () => {
    const body = streakIssueBody(
      red({
        ...NIGHT_26758,
        findings: [
          {
            name: "playwright-e2e",
            state: "failure",
            failedTasks: [],
            totalTasks: null,
            finished: true,
            detail: "step ended failure without a failed turbo task",
            lastLines: ["```", "error: no JUnit report"],
          },
        ],
      }),
    );
    expect(body).toContain("  ```text\n  ~~~\n  error: no JUnit report\n  ```");
  });

  test("a starved night says so instead of listing test failures", () => {
    const body = streakIssueBody({
      verdict: "starved",
      deadline: { hours: 5, status: "running" },
      evidence: {
        ...NIGHT_26758,
        findings: [
          {
            name: "verify-extended",
            state: "running",
            failedTasks: [],
            totalTasks: null,
            finished: false,
            detail: "did not finish (no turbo summary; step state running)",
          },
        ],
      },
    });
    expect(body).toContain(
      "**Starved:** the pipeline was still `running` 5 hours after submission",
    );
    expect(body).not.toContain("failed tasks:");
    expect(body.endsWith(nightMarker(26_758, "starved"))).toBe(true);
  });

  test("a further red night's comment lists what changed since the previous night and tallies the streak", () => {
    const comment = streakCommentBody(red(nextNight(26_900)), {
      nights: new Map([[26_758, "red"]]),
      others: ["AI-1800"],
    });
    expect(comment).toContain("Red again: pipeline [26900]");
    expect(comment).toContain(
      "Previous night: pipeline [26758](https://woodpecker.sjer.red/repos/1/pipeline/26758) on 2026-12-16 at `f7eaa46b7eb1` (failure).",
    );
    // The issue body already lists the commits since the last green night.
    expect(comment).toContain(
      "444 commits ([compare](https://github.com/shepherdjerred/monorepo/compare/0099774e8684a1d071e345e5d54b66501703129d...f7eaa46b7eb16765328af75b0e8a8be0aa246db2))\n",
    );
    expect(comment).toContain(
      "Streak: 2 nights recorded on this issue: 2 red, 0 starved.",
    );
    expect(comment).toContain(
      "Other open `nightly-extended-red` issues: AI-1800.",
    );
    expect(reportedNights([comment])).toEqual(new Map([[26_900, "red"]]));
  });

  test("the first report on an adopted issue lists the commits since the last green night", () => {
    const comment = streakCommentBody(red(), { nights: new Map(), others: [] });
    expect(comment).not.toContain("### Since the previous night");
    expect(comment).toContain("444 commits");
    expect(comment).toContain("newest first:");
    expect(comment).toContain(
      "Streak: 1 night recorded on this issue: 1 red, 0 starved.",
    );
  });

  test("the closing comment tallies the streak it ends", () => {
    const green = { ...red(), verdict: "green" as const };
    expect(
      streakClosingBody(
        green,
        new Map([
          [26_758, "red"],
          [26_900, "starved"],
        ]),
      ),
    ).toBe(
      `Green at pipeline [26758](https://woodpecker.sjer.red/repos/1/pipeline/26758) on 2026-12-16 at \`f7eaa46b7eb1\`; closing this streak (2 nights recorded on this issue: 1 red, 1 starved).\n\n${nightMarker(26_758, "green")}`,
    );
  });
});

describe("one issue per red streak", () => {
  test("the first red night creates the streak issue", async () => {
    const fake = fakeStreakTracker();
    expect(await reportNightToTracker(fake.tracker, red())).toEqual({
      action: "created",
      issue: "AI-5001",
    });
    expect(fake.issues).toHaveLength(1);
    expect(fake.issues[0]?.title).toBe(
      "Nightly extended CI is red since 2026-12-16",
    );
  });

  test("further red nights comment once each on the same issue", async () => {
    const fake = fakeStreakTracker();
    await reportNightToTracker(fake.tracker, red());
    expect(
      await reportNightToTracker(fake.tracker, red(nextNight(26_900))),
    ).toEqual({ action: "commented", issue: "AI-5001" });
    expect(
      await reportNightToTracker(fake.tracker, red(nextNight(26_900))),
    ).toEqual({ action: "already-reported", issue: "AI-5001" });
    expect(fake.issues).toHaveLength(1);
    expect(fake.issues[0]?.comments).toHaveLength(1);
  });

  test("a retry after a lost create response finds the issue and writes nothing", async () => {
    const fake = fakeStreakTracker();
    fake.loseNextResponse();
    await expect(reportNightToTracker(fake.tracker, red())).rejects.toThrow(
      "response lost",
    );
    expect(await reportNightToTracker(fake.tracker, red())).toEqual({
      action: "already-reported",
      issue: "AI-5001",
    });
    expect(fake.issues).toHaveLength(1);
    expect(fake.issues[0]?.comments).toHaveLength(0);
  });

  test("an adopted issue takes the first automated report as a comment", async () => {
    const fake = fakeStreakTracker([ADOPTED_AI_1730]);
    expect(await reportNightToTracker(fake.tracker, red())).toEqual({
      action: "commented",
      issue: "AI-1730",
    });
    expect(fake.issues).toHaveLength(1);
    expect(fake.issues[0]?.comments[0]).toContain("444 commits");
  });

  test("the first green night comments and closes; a later green night does nothing", async () => {
    const fake = fakeStreakTracker([ADOPTED_AI_1730]);
    await reportNightToTracker(fake.tracker, red());
    const green: ExtendedVerifyNightReport = {
      verdict: "green",
      deadline: null,
      evidence: nextNight(26_900, "success"),
    };
    fake.loseNextResponse();
    await expect(reportNightToTracker(fake.tracker, green)).rejects.toThrow(
      "response lost",
    );
    expect(await reportNightToTracker(fake.tracker, green)).toEqual({
      action: "closed",
      issue: "AI-1730",
    });
    expect(fake.issues[0]).toMatchObject({ open: false });
    expect(fake.issues[0]?.comments).toHaveLength(2);
    expect(fake.issues[0]?.comments[1]).toContain("Green at pipeline [26900]");
    expect(await reportNightToTracker(fake.tracker, green)).toEqual({
      action: "none",
      detail: "no open streak issue",
    });
  });
});

test("a green report for an older night does not close a streak a later night extended", async () => {
  const fake = fakeStreakTracker();
  await reportNightToTracker(fake.tracker, red());
  await reportNightToTracker(fake.tracker, red(nextNight(26_900)));
  const olderGreen: ExtendedVerifyNightReport = {
    verdict: "green",
    deadline: null,
    evidence: nextNight(26_800, "success"),
  };
  expect(await reportNightToTracker(fake.tracker, olderGreen)).toEqual({
    action: "none",
    detail:
      "a later night is recorded on AI-5001; pipeline 26800 does not end that streak",
  });
  expect(fake.issues[0]).toMatchObject({ open: true });
  expect(fake.issues[0]?.comments).toHaveLength(1);
});

const trackerError = (message: string, code: string, status: number) =>
  Response.json(
    { error: { message, code: -32_003, data: { code, httpStatus: status } } },
    { status },
  );

describe("live Tracker port", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
  const respond = (
    handler: (path: string, body: unknown) => Response,
  ): void => {
    globalThis.fetch = Object.assign(
      (url: string | URL | Request, options?: RequestInit) => {
        const target = new URL(url instanceof Request ? url.url : url);
        const body =
          typeof options?.body === "string"
            ? JSON.parse(options.body)
            : JSON.parse(target.searchParams.get("input") ?? "null");
        return Promise.resolve(handler(target.pathname, body));
      },
      { preconnect: originalFetch.preconnect },
    );
  };

  test("creates the streak issue in AI with the label, as the Workflow run's runner actor", async () => {
    const calls: { path: string; body: unknown }[] = [];
    respond((path, body) => {
      calls.push({ path, body });
      return Response.json({
        result: {
          data: path.endsWith("issues.list")
            ? { items: [], nextCursor: null, total: 0 }
            : { identifier: "AI-5001" },
        },
      });
    });
    await expect(
      ciExtendedVerifyReportActivities.reportExtendedVerifyNight(red()),
    ).resolves.toEqual({ action: "created", issue: "AI-5001" });
    expect(calls.map((call) => call.path)).toEqual([
      "/trpc/issues.list",
      "/trpc/issues.create",
    ]);
    expect(calls[0]?.body).toMatchObject({
      teamKey: "AI",
      labels: ["nightly-extended-red"],
      states: ["triage", "backlog", "unstarted", "started"],
    });
    expect(calls[1]?.body).toMatchObject({
      actor: { key: "runner:temporal:nightly-run", kind: "runner" },
      teamKey: "AI",
      labels: ["nightly-extended-red", "Bug"],
      projectSlug: "ci-verification",
      assigneeKey: NIGHTLY_RED_OWNER,
      title: "Nightly extended CI is red since 2026-12-16",
    });
  });

  test("paused writes are a recorded outcome; a rejected request is not retried", async () => {
    respond((path) =>
      path.endsWith("issues.list")
        ? Response.json({
            result: { data: { items: [], nextCursor: null, total: 0 } },
          })
        : trackerError("Tracker writes are paused", "FORBIDDEN", 403),
    );
    await expect(
      ciExtendedVerifyReportActivities.reportExtendedVerifyNight(red()),
    ).resolves.toEqual({
      action: "paused",
      detail: "Tracker writes are paused",
    });
    respond((path) =>
      path.endsWith("issues.list")
        ? Response.json({
            result: { data: { items: [], nextCursor: null, total: 0 } },
          })
        : trackerError(
            "Unknown label nightly-extended-red",
            "BAD_REQUEST",
            400,
          ),
    );
    await expect(
      ciExtendedVerifyReportActivities.reportExtendedVerifyNight(red()),
    ).rejects.toMatchObject({
      nonRetryable: true,
      type: "CiExtendedVerifyReportContractError",
    });
  });
});
