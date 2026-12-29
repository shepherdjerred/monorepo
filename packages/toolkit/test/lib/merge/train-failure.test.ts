import { describe, expect, test } from "vitest";
import { classifyTrainFailure } from "#lib/merge/train-failure.ts";
import type { TrainFailureBatch } from "#lib/merge/train-failure-types.ts";

const ROOT = "/woodpecker/src/github.com/shepherdjerred/monorepo";

/** A step log in Turbo's shape; `lines` are excerpts of real train failures. */
function stepLog(
  id: string,
  dir: string,
  lines: readonly string[],
  extra: readonly string[] = [],
): string {
  const prefix = id.replace("#", ":");
  return [
    ...lines.map((line) => `${prefix}: ${line}`),
    `${id}:  ERROR  command (${ROOT}/${dir}) /mise/bun run x exited (1)`,
    ` Failed:    ${[id, ...extra].join(", ")}`,
    "",
  ].join("\n");
}

function batch(pr: number, ...files: string[]): TrainFailureBatch {
  return { batchId: `MB-${String(pr)}`, members: [{ pr, files }] };
}

function classify(log: string, ...batches: TrainFailureBatch[]) {
  return classifyTrainFailure({ steps: [step(log)], batches });
}

function step(log: string, name = "verify", exitCode = 1) {
  return { name, exitCode, log };
}

const MEDIA_LINT = stepLog("@shepherdjerred/media#lint", "packages/media", [
  "Found 0 warnings and 0 errors.",
  "  \u{1B}[31merror\u{1B}[0m layer-coverage: src/testing/statement-count.ts belongs to no declared layer",
]);

const HOOK_TIMEOUT = stepLog("@homelab/cdktn#test:ci", "packages/cdktn", [
  " RUN  v5.1.2 /woodpecker/src",
  " FAIL  src/seaweedfs.test.ts > seaweedfs",
  "HookTimeoutError: Hook timed out in 10000ms.",
  "⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯",
]);

const knipLog = (...lines: string[]) =>
  stepLog("//#knip", "", [...lines, "65 |   opts: RunOptions = {},"]);

describe("Knip split", () => {
  const file = "packages/tracker/src/shared/mentions.ts";
  const second = "packages/media/src/client/startup/report-errors.ts";
  const docs = batch(1, "README.md");
  const stack = {
    batchId: "MB-2",
    members: [
      { pr: 2, files: [file] },
      { pr: 3, files: [second] },
    ],
  };
  const other = batch(4, "packages/media/src/index.ts");
  const types = [
    "Unused exported types (2)",
    `BacklinkEntityKind   type  ${file}:55:13`,
    `MentionSourceStatus  type  ${file}:56:13`,
  ];

  test("uses an entire stack for unused types or files, never a culprit", () => {
    for (const input of [
      knipLog(...types),
      knipLog("Unused files (1)", second),
      knipLog("Unused files (2)", file, second),
    ]) {
      expect(classify(input, docs, stack, other)).toMatchObject({
        kind: "split",
        batchId: "MB-2",
      });
    }
  });

  test("suggests a whole batch for unused exports with or without a parent", () => {
    const entry = `runWeeklyRenovateSweepReminder  renovate  function  ${file}:128:23`;
    const single = knipLog("Unused exports (1)", entry);
    for (const input of [
      single,
      knipLog("Unused exports (2)", entry, `client  variable  ${second}:2:1`),
    ]) {
      expect(classify(input, docs, stack, other)).toMatchObject({
        kind: "split",
        batchId: stack.batchId,
      });
    }
    expect(classify(single, docs, stack, batch(4, file)).kind).toBe("bisect");
    for (const input of [
      knipLog("Unused exports (2)", entry),
      knipLog("Unused exports (1)", entry, "Unused files (1)", second),
      knipLog("Unused exports (1)", `client  unknown  ${file}:1:2`),
      knipLog("Unused exports (1)", `client  variable  ${file}:1`),
      knipLog(
        "Unused exports (2)",
        entry,
        "other  class  packages/media/src/index.ts:3:2",
      ),
    ])
      expect(classify(input, docs, stack, other).kind).toBe("bisect");
  });

  test("uses a complete subpath report only when one batch owns every manifest", () => {
    const a = "packages/finance/package.json";
    const b = "packages/mailbox/package.json";
    const entry = `#architecture  ${a}:10:6`;
    const report = knipLog("Unused subpaths (2)", entry, `#lib/*  ${b}:12:5`);
    const owner = batch(2, a, b);
    expect(classify(report, docs, owner, other)).toMatchObject({
      kind: "split",
      batchId: owner.batchId,
    });
    expect(classify(report, docs, batch(2, a), batch(4, b)).kind).toBe(
      "bisect",
    );
    for (const input of [
      knipLog("Unused subpaths (2)", entry),
      knipLog("Unused subpaths (1)", entry, "Unused files (1)", file),
      knipLog("Unused subpaths (1)", `#lib  ${a}`),
      knipLog("Unused subpaths (1)", `#lib  ${file}:10:6`),
      knipLog("Unused subpaths (1)", `other  ${a}:10:6`),
    ])
      expect(classify(input, docs, batch(2, a, b, file), other).kind).toBe(
        "bisect",
      );
  });

  test("keeps ordinary bisection for incomplete, mixed or ambiguous reports", () => {
    for (const result of [
      classify(knipLog(...types), docs, stack),
      classify(knipLog(...types), docs, stack, batch(4, file)),
      classify(knipLog(...types), docs, stack, {
        batchId: "MB-4",
        members: [{ pr: 4, files: null }],
      }),
      classify(knipLog("Unused files (2)", file), docs, stack, other),
      classify(
        knipLog("Unused files (2)", file, "packages/other/src/missing.ts"),
        docs,
        stack,
        other,
      ),
      classify(
        knipLog("Unused files (2)", file, second),
        docs,
        batch(2, file),
        batch(4, second),
      ),
      classify(
        knipLog(...types, "Unlisted dependencies (1)", "foo  package.json"),
        docs,
        stack,
        other,
      ),
      classify(knipLog("Unused exported types (1)", file), docs, stack, other),
      classifyTrainFailure({
        steps: [step(knipLog(...types)), step(MEDIA_LINT)],
        batches: [docs, stack, other],
      }),
    ])
      expect(result.kind).toBe("bisect");
  });
});

describe("script coverage split", () => {
  const threshold =
    "ERROR: Coverage for functions (89.64%) does not meet global threshold (90%)";
  const start = "Checking migrated scripts in scripts";
  const log = stepLog("//#script-coverage", "", [start, threshold]);
  const other = batch(1, "packages/ops-model/src/merge/train.ts");
  const source = batch(2, "scripts/ci/mutation/index.ts", "bun.lock");
  const docs = batch(3, "README.md");
  test("suggests one whole batch without calling it a culprit", () => {
    expect(classify(log, other, source, docs)).toMatchObject({
      kind: "split",
      batchId: "MB-2",
    });
  });
  test("requires complete, unambiguous evidence in the root scripts run", () => {
    for (const result of [
      classify(log, other, source),
      classify(log, other, source, batch(4, "ci/scripts/another.ts")),
      classify(log, other, docs, batch(4, "scripts/README.md")),
      classify(log, other, source, {
        batchId: "MB-3",
        members: [{ pr: 3, files: null }],
      }),
      classify(
        stepLog("//#script-coverage", "", [
          start,
          "Checking migrated scripts in packages/toolkit",
          threshold,
        ]),
        other,
        source,
        docs,
      ),
      classify(
        stepLog("//#script-coverage", "", [start, "Error: unrelated"]),
        other,
        source,
        docs,
      ),
      classifyTrainFailure({
        steps: [step(log), step(MEDIA_LINT)],
        batches: [other, source, docs],
      }),
    ])
      expect(result.kind).toBe("bisect");
  });
});

describe("workspace test split", () => {
  const id = "@shepherdjerred/dotfiles-scripts#test:ci";
  const dir = "packages/dotfiles";
  const failed = "scripts/herdr-exhausted.test.ts";
  const log = stepLog(id, dir, [
    ` FAIL  ${failed} > agent status`,
    " ❯ ../../../../../../tmp/agents-mod-test/runner.js:42:1",
  ]);
  const shared = batch(1, "bun.lock");
  const owner = batch(2, `${dir}/mods/my-agents/main.js`);
  const docs = batch(3, "README.md");
  const batches = [shared, owner, docs];

  test("suggests a whole stack without attributing a shared failure", () => {
    const stack = {
      batchId: owner.batchId,
      members: [...owner.members, { pr: 4, files: [`${dir}/machines.js`] }],
    };
    expect(classify(log, shared, stack, docs)).toEqual({
      kind: "split",
      batchId: "MB-2",
      evidence: `${id} failed. Only MB-2 touched ${dir}/. Another batch changed a shared input`,
    });
  });

  test("handles a failed Cargo test without a source diagnostic", () => {
    const cargo = stepLog(
      "@shepherdjerred/llm-gateway#test:ci",
      "packages/llm-gateway",
      ["test result: FAILED. 0 passed; 2 failed; 0 ignored"],
    );
    expect(
      classifyTrainFailure({
        steps: [step(cargo, "verify", 101)],
        batches: [
          batch(1, "scripts/renovate-mirrored-pins.test.ts"),
          batch(
            2,
            "packages/errors-rust/src/lib.rs",
            "packages/llm-gateway/Cargo.lock",
          ),
          docs,
        ],
      }),
    ).toMatchObject({ kind: "split", batchId: "MB-2" });
  });

  test("preserves file evidence and ordinary attribution", () => {
    expect(classify(log, owner, docs, batch(4, "other"))).toMatchObject({
      kind: "culprit",
      pr: 2,
    });
    const named = batch(4, `${dir}/${failed}`);
    expect(classify(log, shared, owner, named)).toMatchObject({
      kind: "culprit",
      pr: 4,
    });
    expect(
      classify(log, shared, named, batch(5, `${dir}/${failed}`)).kind,
    ).toBe("bisect");
  });

  test("keeps ordinary halves when the workspace evidence is ambiguous", () => {
    for (const result of [
      classify(log, shared, owner),
      classify(log, shared, owner, batch(4, `${dir}/other.ts`)),
      classify(log, shared, docs, batch(4, `${dir}-other/main.ts`)),
      classify(log, shared, owner, { batchId: "MB-4", members: [] }),
      classify(log, shared, owner, {
        batchId: "MB-4",
        members: [{ pr: 4, files: null }],
      }),
      classify(stepLog(id, dir, [" FAIL  ../other/a.test.ts"]), ...batches),
      classify(
        stepLog(id, dir, [" FAIL  ../../../../tmp/run.test.ts"]),
        ...batches,
      ),
      classify(stepLog(id, dir, ["unknown test error"]), ...batches),
      classify(
        stepLog(id, dir, [` FAIL  ${failed} > case`, " ❯ ../other/run.ts:3:1"]),
        ...batches,
      ),
      classify(stepLog(id + ":core", dir, ["failed"]), ...batches),
      classify(stepLog("@scope/pkg#build", dir, ["failed"]), ...batches),
      classify(stepLog("@scope/pkg#lint", dir, ["failed"]), ...batches),
      classify(stepLog("//#test:ci", "", ["failed"]), ...batches),
    ])
      expect(result.kind).toBe("bisect");
  });

  test("requires a single failed verify task", () => {
    for (const steps of [
      [step(log, "other")],
      [step(log, "verify", 137)],
      [step(log, "verify", 101)],
      [step(log), step("timeout", "playwright-e2e", 124)],
      [step(log + stepLog("@scope/pkg#build", dir, ["failed"]))],
    ])
      expect(classifyTrainFailure({ steps, batches }).kind).toBe("bisect");
  });
});

describe("grouped workspace test split", () => {
  const dir = "packages/infra/src/app";
  const id = "@infra/app#test:ci:core";
  const heading = "⎯⎯ Failed Tests 1 ⎯⎯";
  const failure = " FAIL  scripts/bootstrap.test.ts > renders manifests";
  const frame = " ❯ bind ../../scripts/helm/render.ts:177:15";
  const end = "⎯⎯[1/1]⎯";
  const report = [heading, failure, frame, end];
  const log = stepLog(id, dir, report);
  const owner = batch(2, `${dir}/src/index.ts`);
  const shared = batch(1, "scripts/check.ts");
  const docs = batch(3, "README.md");
  const batches = [shared, owner, docs];
  const sibling = batch(4, "packages/infra/images/image.ts");

  test("isolates the whole workspace stack for a complete local report", () => {
    const stack = {
      batchId: owner.batchId,
      members: [
        ...owner.members,
        { pr: 5, files: ["packages/infra/other.ts"] },
      ],
    };
    const local = stepLog(id, dir, [
      "⎯⎯ Failed Tests 2 ⎯⎯",
      failure,
      " ❯ scripts/bootstrap.test.ts:1:2",
      "⎯⎯[1/2]⎯",
      " FAIL  src/other.test.ts > enforces policy",
      " ❯ verify src/other.ts:42:3",
      "⎯⎯[2/2]⎯",
    ]);
    expect(classify(local, shared, stack, sibling)).toEqual({
      kind: "split",
      batchId: "MB-2",
      evidence: `${id} failed. Only MB-2 touched ${dir}/. Another batch changed a shared input`,
    });
  });

  test("expands only stack frames into unambiguous package scripts", () => {
    expect(classify(log, ...batches)).toMatchObject({
      kind: "split",
      batchId: "MB-2",
    });
    expect(classify(log, shared, owner, sibling).kind).toBe("bisect");
    expect(
      classify(stepLog("@infra/app#test:ci", dir, report), ...batches).kind,
    ).toBe("bisect");
    expect(classify(log, owner, docs, sibling)).toMatchObject({
      kind: "culprit",
      pr: 2,
    });
  });

  test("rejects incomplete reports, foreign tests and ambiguous frames", () => {
    for (const lines of [
      [failure, frame, end],
      [heading, frame, end],
      [heading, " FAIL  unknown", frame, end],
      [heading, " FAIL  ../../scripts/foreign.test.ts > case", frame, end],
      [heading, " FAIL  packages/other/foreign.test.ts > case", frame, end],
      [heading, failure, " ❯ ../../../other/run.ts:2:3", end],
      [heading, failure, " ❯ ../../../../other/run.ts:2:3", end],
      [heading, failure, " ❯ packages/other/run.ts:2:3", end],
      [heading, failure, "../../scripts/run.ts(1,2): error TS123", end],
      [heading, failure, " ❯ ../../src/sibling/run.ts:2:3", end],
      [heading, failure, " ❯ /tmp/runner.js:2:3", end],
      [heading, failure, " ❯ unknown frame", end],
      [heading, failure, frame],
      [heading, failure, frame, "⎯⎯[1/2]⎯"],
      [heading, failure, failure, frame, end],
      [...report, end],
      [...report, ...report],
    ])
      expect(classify(stepLog(id, dir, lines), ...batches).kind).toBe("bisect");
  });

  test("requires one grouped verify failure and complete batch evidence", () => {
    for (const result of [
      classify(log, shared, owner),
      classify(log, shared, owner, batch(4, `${dir}/other.ts`)),
      classify(log, shared, owner, batch(4)),
      classify(log, shared, owner, {
        batchId: "MB-4",
        members: [{ pr: 4, files: null }],
      }),
      classify(log, shared, owner, { ...docs, batchId: owner.batchId }),
      classify(log, shared, owner, {
        ...batch(2, "README.md"),
        batchId: "MB-4",
      }),
      classify(stepLog(id + ":extra", dir, report), ...batches),
      classifyTrainFailure({ steps: [step(log, "other")], batches }),
      classifyTrainFailure({ steps: [step(log, "verify", 101)], batches }),
      classifyTrainFailure({ steps: [step(log), step(log)], batches }),
      classify(log + stepLog("@infra/app#build", dir, ["failure"]), ...batches),
    ])
      expect(result.kind).toBe("bisect");
  });
});

describe("culprit", () => {
  test("blames the batch that added the file lint names (#7101)", () => {
    expect(
      classify(
        MEDIA_LINT,
        batch(7101, "packages/media/src/testing/statement-count.ts"),
        batch(7102, "packages/media/src/other.ts"),
      ),
    ).toMatchObject({ kind: "culprit", batchId: "MB-7101", pr: 7101 });
  });

  test("names the PR inside a stacked batch", () => {
    const stack = {
      batchId: "MB-1",
      members: [
        { pr: 1, files: ["README.md"] },
        { pr: 2, files: ["packages/media/src/testing/statement-count.ts"] },
      ],
    };
    expect(classify(MEDIA_LINT, stack, batch(3, "a.ts"))).toMatchObject({
      batchId: "MB-1",
      pr: 2,
    });
  });

  test("follows cap-ratchet's file", () => {
    const log = stepLog("//#cap-ratchet", "", [
      "FAIL max-lines ci/scripts/images/smoke-app-in-image.ts grew: 493 > 490 allowed",
    ]);
    expect(
      classify(
        log,
        batch(6845, "ci/scripts/images/smoke-app-in-image.ts"),
        batch(6940, "a.ts"),
      ),
    ).toMatchObject({ kind: "culprit", pr: 6845 });
  });

  test("follows the package over its system budget", () => {
    const log = stepLog("//#check-system-budgets", "", [
      "packages/temporal (frozen): transitivePairs is 19358, ceiling 19339 (baseline 19148 + 191).",
    ]);
    expect(
      classify(
        log,
        batch(7075, "packages/temporal/src/a.ts"),
        batch(7031, "b"),
      ),
    ).toMatchObject({ kind: "culprit", pr: 7075 });
  });

  test("follows a test standardization violation", () => {
    const log = stepLog("//#check-test-standardization", "", [
      "packages/browser/ci-tests.json (@shepherdjerred/browser): no step in either tier runs test/chromium.integration.test.ts",
    ]);
    expect(
      classify(
        log,
        batch(7014, "packages/browser/ci-tests.json"),
        batch(7015, "a"),
      ),
    ).toMatchObject({ kind: "culprit", pr: 7014 });
  });

  test("falls back to the only batch touching the failed package", () => {
    const log = stepLog("@scope/streambot#test:ci", "packages/streambot", [
      " FAIL  test/a.test.ts > a",
      "AssertionError: expected 1 to be 2",
      "⎯⎯⎯⎯[1/1]⎯",
    ]);
    expect(
      classify(
        log,
        batch(1, "packages/streambot/src/a.ts"),
        batch(2, "README.md"),
      ),
    ).toMatchObject({ kind: "culprit", pr: 1 });
    expect(
      classify(
        log,
        batch(1, "packages/streambot/src/a.ts"),
        batch(2, "bun.lock"),
      ),
    ).toMatchObject({ kind: "bisect" });
    expect(
      classify(
        log,
        batch(1, "packages/streambot/src/a.ts"),
        batch(2, "packages/streambot/src/b.ts"),
      ),
    ).toMatchObject({ kind: "bisect" });
  });
});

describe("bisect", () => {
  test("lint naming an untouched file is a break already on main", () => {
    expect(
      classify(
        MEDIA_LINT,
        batch(1, "packages/media/src/a.ts"),
        batch(2, "a.ts"),
      ),
    ).toMatchObject({ kind: "bisect" });
  });

  test("never attributes check-flag-usage", () => {
    const log = stepLog("//#check-flag-usage", "", [
      "ERROR: packages/flags/src/flag-usage.generated.json is stale.",
    ]);
    expect(
      classify(
        log,
        batch(1, "packages/flags/src/flag-usage.generated.json"),
        batch(2, "a.ts"),
      ),
    ).toMatchObject({ kind: "bisect" });
  });

  test("a ratchet rule change does not blame the named file's author", () => {
    const log = stepLog("//#lint-ratchet", "", [
      "lint-ratchet: the change touches the rules; judging every file",
      "FAIL custom-rules/no-use-effect new offender packages/orange/src/client/root-shell.tsx: 2",
    ]);
    expect(
      classify(
        log,
        batch(6845, "packages/orange/src/client/root-shell.tsx"),
        batch(6580, ".lint-ratchet-baseline.json"),
      ),
    ).toMatchObject({ kind: "bisect" });
  });

  test("a step without a failed task, such as a timeout", () => {
    expect(
      classify(
        "Tasks:    101 successful, 103 total",
        batch(1, "a"),
        batch(2, "b"),
      ),
    ).toMatchObject({ kind: "bisect" });
  });

  test("unreadable changed files", () => {
    expect(
      classify(MEDIA_LINT, batch(1, "a"), {
        batchId: "MB-2",
        members: [{ pr: 2, files: null }],
      }),
    ).toMatchObject({ kind: "bisect" });
  });

  test("no failed step log", () => {
    expect(classifyTrainFailure({ steps: [], batches: [] })).toMatchObject({
      kind: "bisect",
    });
  });
});

const coverage = (lines: string[]) => stepLog("//#script-coverage", "", lines);

describe("Vitest reports in script coverage", () => {
  // #32716 printed a simulated Prisma failure and a network retry before
  // the two real failures, which share a single exception and stack.
  const fake = "FAIL prisma:demo.prisma: prisma format --check";
  const reset =
    "Delivery API transport failed (ECONNRESET, attempt 1/3); retrying in 5ms";
  const report = [
    "Checking migrated scripts in scripts",
    fake,
    reset,
    "⎯⎯⎯ Failed Tests 2 ⎯⎯⎯",
    " FAIL  lib/gates/turbo.test.ts > reader only",
    " FAIL  lib/gates/turbo.test.ts > reader with lint",
    "Error: Reader check exited 1 without a confirmed reader failure",
    " ❯ readerCheckFailed lib/gates/turbo.ts:160:9",
    " ❯ lib/gates/turbo.test.ts:79:26",
    "⎯⎯⎯[1/1]⎯",
  ];
  const owner = batch(2, "scripts/lib/gates/turbo.ts");
  const members = [batch(1, "scripts/other.ts"), owner, batch(3, "bun.lock")];

  test("uses the trace as a split hint and never retries because of fixture noise", () => {
    expect(classify(coverage(report), ...members)).toMatchObject({
      kind: "split",
      batchId: owner.batchId,
    });
    expect(classify(coverage(report), owner)).toMatchObject({ kind: "bisect" });
  });

  test("rejects ambiguous, incomplete and out-of-directory reports", () => {
    for (const log of [
      report.slice(1),
      report.slice(0, -1),
      report.filter((line) => !line.endsWith("reader only")),
      report.map((line) => line.replace("lib/gates/", "../outside/")),
      [...report, "⎯⎯⎯ Failed Tests 1 ⎯⎯⎯"],
    ])
      expect(classify(coverage(log), ...members)).toMatchObject({
        kind: "bisect",
      });
    expect(
      classify(
        coverage(report),
        ...members,
        batch(4, "scripts/lib/gates/turbo.test.ts"),
      ),
    ).toMatchObject({ kind: "bisect" });
  });

  test("requires a transient diagnostic after the final failure name", () => {
    const name = " FAIL  lib/call.test.ts > request";
    for (const lines of [
      [fake, "Read timed out", name, "Error: invalid"],
      [name, reset, "Error: invalid"],
    ])
      expect(classify(coverage(lines), owner)).toMatchObject({
        kind: "bisect",
      });
    expect(
      classify(coverage([fake, reset, name, "Error: read ECONNRESET"]), owner),
    ).toEqual({ kind: "retry" });
  });
});

describe("retry", () => {
  test("a hook timeout, even for a single batch", () => {
    expect(classify(HOOK_TIMEOUT, batch(6996, "a"))).toEqual({ kind: "retry" });
  });

  test("a network timeout outside Vitest", () => {
    const log = stepLog("@scope/the-storm#build", "packages/the-storm", [
      "                   > Read timed out",
    ]);
    expect(classify(log, batch(1, "a"))).toEqual({ kind: "retry" });
  });

  // The end of pipeline 30832's browser step, which `timeout` stopped.
  const interrupted = [
    '@shepherdjerred/console-audit:test:browser: error: script "test:browser" exited with code 130',
    "  Tasks:    101 successful, 103 total",
    "   Time:    29m21.914s ",
  ].join("\n");

  test("a browser step stopped by its time limit", () => {
    const steps = [step(interrupted, "playwright-e2e", 124)];
    expect(classifyTrainFailure({ steps, batches: [] })).toEqual({
      kind: "retry",
    });
  });

  test.each([
    ["another exit code", step(interrupted, "playwright-e2e", 1)],
    ["another step", step(interrupted, "verify", 124)],
    [
      "a test that had already failed",
      step(
        `${interrupted}\n@scope/a:test:e2e:   1 failed`,
        "playwright-e2e",
        124,
      ),
    ],
  ])("not for %s", (_name, failed) => {
    expect(
      classifyTrainFailure({ steps: [failed], batches: [] }),
    ).toMatchObject({ kind: "bisect" });
  });

  test("not when a timeout comes with an assertion", () => {
    const log = stepLog("@scope/a#test", "packages/a", [
      " FAIL  a.test.ts > slow",
      "TestTimeoutError: Test timed out in 5000ms.",
      "⎯⎯⎯⎯[1/2]⎯",
      " FAIL  b.test.ts > wrong",
      "AssertionError: expected 1 to be 2",
      "⎯⎯⎯⎯[2/2]⎯",
    ]);
    expect(classify(log, batch(1, "a"))).toMatchObject({ kind: "bisect" });
  });

  test("not when coverage fails beside a test's injected network error", () => {
    const log = stepLog("//#script-coverage", "", [
      "Delivery API transport failed (ECONNRESET, attempt 1/3); retrying in 5ms",
      "ERROR: Coverage for lines (88.15%) does not meet global threshold (90%)",
    ]);
    expect(classify(log, batch(1, "a"))).toMatchObject({ kind: "bisect" });
  });

  test("not when another failed task is a real defect", () => {
    const defect = stepLog("@scope/b#typecheck", "packages/b", [
      "src/a.ts(1,2): error TS2322: nope",
    ]);
    expect(
      classifyTrainFailure({
        steps: [step(HOOK_TIMEOUT), step(defect)],
        batches: [batch(1, "a")],
      }),
    ).toMatchObject({ kind: "bisect" });
  });
});
