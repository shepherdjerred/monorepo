import { expect, test } from "vitest";
import {
  CI_EXTENDED_REQUIRED_WORKFLOWS,
  CI_EXTENDED_VERIFY_PREFIX,
  classifyRedNight,
  extendedVerifyDeadlineMessage,
  extendedVerifyFailureMessage,
  extendedVerifyMessage,
  extendedVerifySucceeded,
  isTerminalPipelineStatus,
  supersededReceipt,
  type ExtendedVerifyReceipt,
} from "./ci-extended-verify.ts";

const receipt = (
  extra: Partial<ExtendedVerifyReceipt> = {},
): ExtendedVerifyReceipt => ({
  number: 4321,
  url: "https://woodpecker.sjer.red/repos/1/pipeline/4321",
  commit: "a".repeat(40),
  status: "success",
  workflows: [
    { name: "verify-extended", state: "success" },
    { name: "paper-smoke-nightly", state: "success" },
    { name: "verify-coverage-nightly", state: "success" },
    { name: "verify-browser-coverage-nightly", state: "success" },
    { name: "scout-design-audit-nightly", state: "success" },
  ],
  ...extra,
});

test("the nightly message never carries the maintenance prefix", () => {
  expect(extendedVerifyMessage("request-1")).toBe(
    `${CI_EXTENDED_VERIFY_PREFIX}request-1`,
  );
  expect(extendedVerifyMessage("request-1")).not.toContain("ci-maintenance/");
});

test.each(["created", "pending", "running", "blocked"])(
  "%s keeps polling",
  (status) => {
    expect(isTerminalPipelineStatus(status)).toBe(false);
  },
);
test.each([
  "success",
  "failure",
  "error",
  "killed",
  "canceled",
  "declined",
  "skipped",
])("%s is terminal", (status) => {
  expect(isTerminalPipelineStatus(status)).toBe(true);
});

test("only a receipt without the verification workflow is superseded", () => {
  expect(
    supersededReceipt(
      receipt({
        workflows: [{ name: "extended-superseded", state: "success" }],
      }),
    ),
  ).toBe(true);
  expect(supersededReceipt(receipt())).toBe(false);
  expect(
    supersededReceipt(
      receipt({
        workflows: [
          { name: "extended-superseded", state: "success" },
          { name: "verify-extended", state: "success" },
        ],
      }),
    ),
  ).toBe(false);
  expect(supersededReceipt(receipt({ workflows: [] }))).toBe(false);
});

test("a green receipt ran verify-extended to success; a skipped lane is not green", () => {
  expect(extendedVerifySucceeded(receipt())).toBe(true);
  expect(
    extendedVerifySucceeded(
      receipt({
        workflows: [
          { name: "verify-extended", state: "skipped" },
          { name: "paper-smoke-nightly", state: "success" },
          { name: "verify-coverage-nightly", state: "success" },
          { name: "verify-browser-coverage-nightly", state: "success" },
          { name: "scout-design-audit-nightly", state: "success" },
        ],
      }),
    ),
  ).toBe(false);
  // A pipeline missing any required workflow is never green, even when
  // everything it did run passed.
  const required = [
    "verify-extended",
    "paper-smoke-nightly",
    "verify-coverage-nightly",
    "verify-browser-coverage-nightly",
    "scout-design-audit-nightly",
  ];
  for (const missing of required) {
    const partial = receipt({
      workflows: required
        .filter((name) => name !== missing)
        .map((name) => ({ name, state: "success" })),
    });
    expect(extendedVerifySucceeded(partial)).toBe(false);
    expect(extendedVerifyFailureMessage(partial)).toContain(
      `no ${missing} workflow ran`,
    );
  }
  expect(extendedVerifySucceeded(receipt({ workflows: [] }))).toBe(false);
  // The Paper trial is report-only: a night is green with or without it.
  for (const name of ["paper-e2e-nightly", "paper-full-nightly"])
    expect(CI_EXTENDED_REQUIRED_WORKFLOWS).not.toContain(name);
  expect(extendedVerifySucceeded(receipt({ status: "failure" }))).toBe(false);
  expect(
    extendedVerifySucceeded(
      receipt({
        workflows: [
          { name: "verify-extended", state: "success" },
          { name: "paper-smoke-nightly", state: "success" },
          { name: "verify-coverage-nightly", state: "success" },
          { name: "verify-browser-coverage-nightly", state: "success" },
          { name: "scout-design-audit-nightly", state: "success" },
          { name: "other", state: "failure" },
        ],
      }),
    ),
  ).toBe(false);
});

const withPaperSmoke = (smoke: string) =>
  receipt({
    status: smoke === "success" ? "success" : "failure",
    workflows: [
      { name: "verify-extended", state: "success" },
      { name: "paper-smoke-nightly", state: smoke },
      { name: "verify-coverage-nightly", state: "success" },
      { name: "verify-browser-coverage-nightly", state: "success" },
      { name: "scout-design-audit-nightly", state: "success" },
    ],
  });

const withDesignAudit = (audit: string) =>
  receipt({
    status: audit === "success" ? "success" : "failure",
    workflows: [
      { name: "verify-extended", state: "success" },
      { name: "paper-smoke-nightly", state: "success" },
      { name: "verify-coverage-nightly", state: "success" },
      { name: "verify-browser-coverage-nightly", state: "success" },
      { name: "scout-design-audit-nightly", state: audit },
    ],
  });

test("the nightly Paper smoke is a second workflow that must also pass", () => {
  expect(extendedVerifySucceeded(withPaperSmoke("success"))).toBe(true);
  expect(extendedVerifySucceeded(withPaperSmoke("failure"))).toBe(false);
  expect(extendedVerifyFailureMessage(withPaperSmoke("failure"))).toContain(
    "paper-smoke-nightly=failure",
  );
  expect(supersededReceipt(withPaperSmoke("success"))).toBe(false);
});

test("the nightly Scout design audit is a third workflow that must also pass", () => {
  expect(extendedVerifySucceeded(withDesignAudit("success"))).toBe(true);
  expect(extendedVerifySucceeded(withDesignAudit("failure"))).toBe(false);
  expect(extendedVerifyFailureMessage(withDesignAudit("failure"))).toContain(
    "scout-design-audit-nightly=failure",
  );
});

test("the failure message names the pipeline, its URL, the selected source, and the red workflows", () => {
  const message = extendedVerifyFailureMessage(
    receipt({
      commit: "b".repeat(40),
      status: "failure",
      workflows: [
        { name: "verify-extended", state: "failure" },
        { name: "extended-superseded", state: "success" },
      ],
    }),
    "a".repeat(40),
  );
  expect(message).toContain("pipeline 4321");
  expect(message).toContain("ended failure");
  expect(message).toContain("verify-extended=failure");
  expect(message).not.toContain("extended-superseded=");
  expect(message).toContain(
    "https://woodpecker.sjer.red/repos/1/pipeline/4321",
  );
  expect(message).toContain("a".repeat(12));
  expect(message).not.toContain("b".repeat(12));
  expect(
    extendedVerifyFailureMessage(
      receipt({ commit: "b".repeat(40), status: "success", workflows: [] }),
    ),
  ).toContain(
    `at ${"b".repeat(12)} (no verify-extended workflow ran, no paper-smoke-nightly workflow ran, no verify-coverage-nightly workflow ran, no verify-browser-coverage-nightly workflow ran, no scout-design-audit-nightly workflow ran)`,
  );
});

const finding = (finished: boolean) => ({
  name: "verify-extended",
  state: finished ? "failure" : "killed",
  failedTasks: [],
  totalTasks: null,
  finished,
  detail: "",
});

test("a night with no test verdict is starved, not red", () => {
  expect(classifyRedNight([finding(false)], false)).toBe("starved");
  expect(classifyRedNight([finding(false), finding(true)], false)).toBe("red");
  expect(classifyRedNight([], false)).toBe("red");
  expect(classifyRedNight([finding(true)], true)).toBe("starved");
  expect(extendedVerifyDeadlineMessage(receipt({ status: "running" }), 5)).toBe(
    "Extended verify pipeline 4321 did not finish within 5 hours of submission (status running): https://woodpecker.sjer.red/repos/1/pipeline/4321",
  );
});
