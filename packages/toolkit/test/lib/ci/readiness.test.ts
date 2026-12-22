import { describe, expect, test } from "vitest";
import {
  evaluateReadiness,
  pipelineState,
  EXIT_CODES,
} from "#lib/ci/readiness.ts";
import { mainVerdict } from "#lib/ci/main.ts";
import { ciFixture, pendingCi, CI_HEAD } from "./fixtures.ts";

describe("merge readiness", () => {
  test("a green draft cannot satisfy readiness after the PR becomes ready", () => {
    const snapshot = ciFixture();
    if (snapshot.pipeline === null) throw new Error("Missing fixture");
    snapshot.pipeline.pr_draft = true;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
    snapshot.pipeline.pr_draft = false;
    snapshot.pipeline.workflows.push({
      name: "draft-preflight",
      state: "success",
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
  });

  test("ready-event completion still requires a status from that exact pipeline", () => {
    const snapshot = ciFixture();
    if (snapshot.pipeline === null) throw new Error("Missing fixture");
    snapshot.pipeline.event = "pull_request_metadata";
    snapshot.pipeline.event_reason = ["ready_for_review"];
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");
    snapshot.pipeline.number = 8;
    snapshot.pipelineUrl = "https://woodpecker.sjer.red/repos/1/pipeline/8";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
    snapshot.pipeline.workflows = [{ name: "ci-noop", state: "success" }];
    expect(pipelineState(snapshot.pipeline)).toBe("pending");
  });
  test("approval-free rules allow an empty review decision and non-strict behind branch", () => {
    const snapshot = ciFixture();
    snapshot.pr.mergeable_state = "behind";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");
    snapshot.rules.strict = true;
    const behindVerdict = evaluateReadiness(snapshot, CI_HEAD);
    expect(behindVerdict.outcome).toBe("failure");
    expect(behindVerdict.commands).toEqual([
      "toolkit git-spice repo sync --no-prompt --restack=aboves",
    ]);
  });
  test("an early workflow failure returns while sibling checks still run", () => {
    const snapshot = pendingCi();
    snapshot.pipeline?.workflows.push({ name: "lint", state: "failure" });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");
    expect(evaluateReadiness(snapshot, CI_HEAD, "settled").outcome).toBe(
      "waiting",
    );
    snapshot.pipeline = {
      number: 7,
      commit: CI_HEAD,
      status: "failure",
      workflows: [
        { name: "lint", state: "failure" },
        { name: "ci-complete", state: "failure" },
      ],
    };
    snapshot.checks[0] = {
      name: "ci/merge-conflict",
      state: "pass",
      url: null,
      appId: null,
    };
    expect(evaluateReadiness(snapshot, CI_HEAD, "settled").outcome).toBe(
      "failure",
    );
  });
  test("settled mode waits for unfinished siblings even when the pipeline already says failure", () => {
    const snapshot = pendingCi();
    snapshot.pipeline = {
      number: 7,
      commit: CI_HEAD,
      status: "failure",
      workflows: [
        { name: "lint", state: "failure" },
        { name: "tests", state: "running" },
        { name: "ci-complete", state: "failure" },
      ],
    };
    snapshot.checks[0] = {
      name: "ci/merge-conflict",
      state: "pass",
      url: null,
      appId: null,
    };
    expect(evaluateReadiness(snapshot, CI_HEAD, "settled").outcome).toBe(
      "waiting",
    );
  });
  test("service cleanup failures and unfinished optional work do not veto a successful gate", () => {
    const snapshot = ciFixture();
    snapshot.pipeline = {
      number: 7,
      commit: CI_HEAD,
      status: "running",
      workflows: [
        { name: "ci-complete", state: "success" },
        {
          name: "docker-e2e",
          state: "success",
          children: [
            {
              id: 44,
              pid: 3,
              name: "tempo",
              type: "service",
              state: "failure",
              exit_code: 137,
            },
          ],
        },
        { name: "optional", state: "running" },
      ],
    };
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");
  });
  test("lagging and previous-attempt check publication cannot produce ready", () => {
    const snapshot = ciFixture();
    snapshot.checks[1] = {
      name: "ci/woodpecker/pr/ci-complete",
      state: "fail",
      url: "https://woodpecker.sjer.red/repos/1/pipeline/6/2",
      appId: null,
    };
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
    snapshot.checks[1].state = "pass";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
  });
  test("a stale success cannot mask a failed current workflow", () => {
    const snapshot = ciFixture();
    snapshot.pipeline?.workflows.push({
      name: "verify-again",
      state: "failure",
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");
  });
  test("required external checks honor producer identity; optional checks are advisory", () => {
    const snapshot = ciFixture();
    snapshot.checks.push({
      name: "optional-scanner",
      state: "fail",
      url: null,
      appId: null,
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");
    snapshot.rules.checks.push({ name: "security", appId: 42 });
    snapshot.checks.push({
      name: "security",
      state: "pass",
      url: null,
      appId: 43,
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
    snapshot.checks.push({
      name: "security",
      state: "fail",
      url: null,
      appId: 42,
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");
  });
  test("pipeline-level Woodpecker errors surface in failure reasons when workflows list is empty", () => {
    const snapshot = pendingCi();
    snapshot.pipeline = {
      number: 17_341,
      commit: CI_HEAD,
      status: "error",
      event: "pull_request",
      workflows: [],
      errors: [
        {
          type: "generic",
          message:
            "could not load config from forge: failed to fetch config via http",
          is_warning: false,
        },
        {
          type: "Warning",
          message: "benign deprecation notice",
          is_warning: true,
        },
      ],
    };
    const verdict = evaluateReadiness(snapshot, CI_HEAD);
    expect(verdict.outcome).toBe("failure");
    expect(verdict.reasons).toContain("Woodpecker pipeline #17341 failed");
    expect(verdict.reasons).toContain(
      "could not load config from forge: failed to fetch config via http",
    );
    expect(verdict.reasons.join(" ")).not.toContain("benign deprecation");
  });
});

describe("review and structural readiness", () => {
  test("human changes requests survive later non-decisive comments", () => {
    const snapshot = ciFixture();
    const review = {
      id: 1,
      node_id: "PRR_1",
      user: { login: "alice", type: "User" },
      body: "Please fix this",
      html_url: "https://github.com/example/review/1",
      submitted_at: "2026-10-04T01:00:00Z",
      commit_id: CI_HEAD,
    };
    snapshot.reviews = [
      { ...review, state: "CHANGES_REQUESTED" },
      {
        ...review,
        id: 2,
        state: "COMMENTED",
        submitted_at: "2026-10-04T02:00:00Z",
      },
    ];
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("human_action");
    snapshot.reviews.push({
      ...review,
      id: 3,
      state: "APPROVED",
      submitted_at: "2026-10-04T03:00:00Z",
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");
  });
  test("automated review decisions do not invent a human requirement", () => {
    const snapshot = ciFixture();
    snapshot.reviewDecision = "CHANGES_REQUESTED";
    snapshot.reviews.push({
      id: 1,
      node_id: "PRR_bot",
      user: { login: "coderabbitai[bot]", type: "Bot" },
      body: "finding",
      html_url: "https://github.com/example/review/1",
      state: "CHANGES_REQUESTED",
      submitted_at: "2026-10-04T01:00:00Z",
      commit_id: CI_HEAD,
    });
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");
    snapshot.rules.approvals = 1;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("human_action");
  });
  test("head movement, main red, conflict, draft, and closed states are distinct", () => {
    const snapshot = ciFixture();
    expect(evaluateReadiness(snapshot, "c".repeat(40)).outcome).toBe(
      "head_changed",
    );
    snapshot.main.state = "red";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("main_red");
    snapshot.main.state = "green";
    snapshot.pr.mergeable = false;
    snapshot.main.state = "red";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");
    snapshot.main.state = "green";
    snapshot.pr.mergeable = false;
    const conflictVerdict = evaluateReadiness(snapshot, CI_HEAD);
    expect(conflictVerdict.outcome).toBe("failure");
    expect(conflictVerdict.commands).toEqual([
      "toolkit git-spice repo sync --no-prompt --restack=aboves",
    ]);
    snapshot.pr.mergeable = true;
    snapshot.pr.draft = true;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("human_action");
    snapshot.pr.merged = true;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("pr_closed");
    expect(EXIT_CODES.main_red).toBe(5);
  });
  test("a red main never ends a wait while the PR's own evidence is pending", () => {
    const pending = pendingCi();
    pending.main.state = "red";
    for (const policy of ["report", "require", "ignore"] as const)
      expect(
        evaluateReadiness(pending, CI_HEAD, "first-failure", policy).outcome,
      ).toBe("waiting");
    const failed = pendingCi();
    failed.main.state = "red";
    failed.pipeline = {
      number: 7,
      commit: CI_HEAD,
      status: "failure",
      event: "pull_request",
      workflows: [
        { name: "verify", state: "failure" },
        { name: "ci-complete", state: "failure" },
      ],
    };
    expect(evaluateReadiness(failed, CI_HEAD).outcome).toBe("failure");
  });
  test("a ready PR reports, waits through, or ignores a red main by policy", () => {
    const snapshot = ciFixture();
    snapshot.main.state = "red";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("main_red");
    expect(
      evaluateReadiness(snapshot, CI_HEAD, "first-failure", "require").outcome,
    ).toBe("waiting");
    expect(
      evaluateReadiness(snapshot, CI_HEAD, "first-failure", "ignore").outcome,
    ).toBe("ready");
    snapshot.main.state = "green";
    for (const policy of ["report", "require", "ignore"] as const)
      expect(
        evaluateReadiness(snapshot, CI_HEAD, "first-failure", policy).outcome,
      ).toBe("ready");
  });
  test("absence, incomplete merge metadata, and evidence races remain pending", () => {
    const snapshot = ciFixture();
    snapshot.pipeline = null;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
    snapshot.pipeline = ciFixture().pipeline;
    snapshot.pr.mergeable = null;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
    snapshot.pr.mergeable = true;
    snapshot.consistent = false;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
  });
  test("update-restricted trunk ruleset explains mergeable_state blocked without weakening gates", () => {
    const snapshot = ciFixture();
    snapshot.pr.mergeable = true;
    snapshot.pr.mergeable_state = "blocked";
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");

    snapshot.rules.restrictsUpdates = true;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");

    snapshot.pr.mergeable = false;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");

    snapshot.pr.mergeable = true;
    snapshot.pr.draft = true;
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("human_action");

    snapshot.pr.draft = false;
    snapshot.checks[0] = {
      name: "ci/merge-conflict",
      state: "pending",
      url: null,
      appId: null,
    };
    expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");
  });
  test("unknown states fail loudly", () => {
    expect(() =>
      pipelineState({
        number: 7,
        commit: CI_HEAD,
        status: "new-status",
        workflows: [],
      }),
    ).toThrow("Unknown Woodpecker");
  });
});

test("ruleset without ci/woodpecker/pr/* is ready without a standalone PR pipeline once required checks pass", () => {
  const snapshot = ciFixture();
  snapshot.pipeline = null;
  snapshot.pipelineUrl = null;
  snapshot.rules.checks = [
    { name: "ci/merge-conflict", appId: null },
    { name: "ci/code-review", appId: null },
  ];
  snapshot.checks = [
    { name: "ci/merge-conflict", state: "pass", url: null, appId: null },
    { name: "ci/code-review", state: "pass", url: null, appId: null },
  ];

  const ready = evaluateReadiness(snapshot, CI_HEAD);
  expect(ready).toEqual({
    outcome: "ready",
    reasons: [
      "Pre-queue checks passed; submit with toolkit pr land to verify and merge via Merge Train.",
    ],
    commands: [],
  });

  snapshot.checks[1] = {
    name: "ci/code-review",
    state: "pending",
    url: null,
    appId: null,
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");

  snapshot.checks[1] = {
    name: "ci/code-review",
    state: "fail",
    url: null,
    appId: null,
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");

  // Opt-in standalone PR pipeline still surfaces running, blocked, failed, and passed states
  snapshot.checks[1] = {
    name: "ci/code-review",
    state: "pass",
    url: null,
    appId: null,
  };
  snapshot.pipeline = {
    number: 12,
    commit: CI_HEAD,
    status: "running",
    workflows: [{ name: "verify", state: "running" }],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("waiting");

  snapshot.pipeline.status = "blocked";
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("human_action");

  snapshot.pipeline = {
    number: 12,
    commit: CI_HEAD,
    status: "failure",
    workflows: [{ name: "verify", state: "failure" }],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");

  snapshot.pipeline = {
    number: 12,
    commit: CI_HEAD,
    status: "success",
    workflows: [{ name: "verify", state: "success" }],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD)).toMatchObject({
    outcome: "ready",
    reasons: [
      "Blocking checks passed; no human review or merge conflicts remain.",
    ],
  });

  // Cancelled legacy PR pipeline is ignored under Merge-Train-First.
  snapshot.pipeline = {
    number: 13,
    commit: CI_HEAD,
    status: "killed",
    workflows: [{ name: "verify", state: "killed" }],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD)).toMatchObject({
    outcome: "ready",
    reasons: [
      "Pre-queue checks passed; submit with toolkit pr land to verify and merge via Merge Train.",
    ],
  });

  // Passing draft-preflight on a now-ready PR at the same SHA does not stall readiness.
  snapshot.pr.draft = false;
  snapshot.pipeline = {
    number: 14,
    commit: CI_HEAD,
    status: "success",
    pr_draft: true,
    workflows: [{ name: "draft-preflight", state: "success" }],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD)).toMatchObject({
    outcome: "ready",
    reasons: [
      "Pre-queue checks passed; submit with toolkit pr land to verify and merge via Merge Train.",
    ],
  });

  // A genuinely failing draft-preflight still fails fast even when marked ready.
  snapshot.pipeline = {
    number: 15,
    commit: CI_HEAD,
    status: "failure",
    pr_draft: true,
    workflows: [{ name: "draft-preflight", state: "failure" }],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");

  // Zero-workflow pull_request_metadata error (e.g. review/merge bot edit 403)
  // and manual restart of skipped Merge-Train-First PR ("pipeline definition not found")
  // do not block queue admission.
  snapshot.pipeline = {
    number: 16,
    commit: CI_HEAD,
    event: "pull_request_metadata",
    status: "error",
    workflows: [],
    errors: [
      {
        type: "generic",
        message: "actor is not permitted to run CI",
        is_warning: false,
      },
    ],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");

  snapshot.pipeline = {
    number: 17,
    commit: CI_HEAD,
    event: "pull_request",
    status: "error",
    workflows: [],
    errors: [
      {
        type: "generic",
        message: "pipeline definition not found",
        is_warning: false,
      },
    ],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("ready");

  // A genuine zero-workflow pull_request config error still fails fast.
  snapshot.pipeline = {
    number: 18,
    commit: CI_HEAD,
    event: "pull_request",
    status: "error",
    workflows: [],
    errors: [
      {
        type: "generic",
        message: "yaml syntax error in generated pipeline",
        is_warning: false,
      },
    ],
  };
  expect(evaluateReadiness(snapshot, CI_HEAD).outcome).toBe("failure");
});

test("main stays red during recovery, detects early failure, and clears on success", () => {
  const failed = {
    number: 6,
    commit: CI_HEAD,
    status: "failure",
    workflows: [],
  };
  expect(mainVerdict({ ...failed, number: 7, status: "running" }, failed)).toBe(
    "red",
  );
  expect(
    mainVerdict(
      {
        ...failed,
        number: 7,
        status: "running",
        workflows: [{ name: "verify", state: "failure" }],
      },
      null,
    ),
  ).toBe("red");
  expect(mainVerdict({ ...failed, number: 7, status: "success" }, failed)).toBe(
    "green",
  );
});

test("cancelled main verdicts stay red and unknown workflow contracts fail loudly", () => {
  const cancelled = {
    number: 6,
    commit: CI_HEAD,
    status: "killed",
    workflows: [],
  };
  expect(mainVerdict(null, cancelled)).toBe("red");
  expect(() =>
    mainVerdict(
      {
        ...cancelled,
        status: "running",
        workflows: [{ name: "verify", state: "new-status" }],
      },
      null,
    ),
  ).toThrow("Unknown Woodpecker");
});
