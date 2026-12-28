import { describe, expect, test } from "vitest";
import { classifyTrainFailure } from "#lib/merge/train-failure.ts";

const ERROR = "error: lockfile had changes, but lockfile is frozen";
const END =
  'CI_INSTALL_DIAGNOSTIC {"schemaVersion":1,"elapsedSeconds":0,"exitCode":1}';
const log = [ERROR, "note: try re-running without --frozen-lockfile", END].join(
  "\n",
);
const gates = { name: "train-gates", exitCode: 1, log };
const verify = { ...gates, name: "verify" };
const report = "CI task diagnostics: ci-handoff/32638/diagnostics-verify.json";

function batch(id: string, files: readonly string[] | null) {
  return { batchId: id, members: [{ pr: Number(id), files }] };
}

const one = batch("1", ["README.md"]);
const two = batch("2", ["bun.lock"]);
const three = batch("3", ["packages/a/src/a.ts"]);

describe("frozen install split", () => {
  test.each([
    "bun.lock",
    "bun.lockb",
    "package.json",
    "packages/a/sub/package.json",
    "bunfig.toml",
    "patches/lib.patch",
    "ci/scripts/bun-install.sh",
  ])("suggests testing the only batch that touched %s separately", (file) => {
    expect(
      classifyTrainFailure({
        steps: [
          { ...gates, log: log.replaceAll("\n", "\r\n") + "\r\n" },
          verify,
        ],
        batches: [one, batch("2", [file]), three],
      }),
    ).toMatchObject({ kind: "split", batchId: "2" });
  });

  test("keeps a stack with multiple input changes together", () => {
    const stack = {
      batchId: "2",
      members: [...two.members, { pr: 4, files: ["package.json"] }],
    };
    expect(
      classifyTrainFailure({
        steps: [gates],
        batches: [one, stack, three],
      }),
    ).toMatchObject({ kind: "split", batchId: "2" });
  });

  const manifest = batch("4", ["packages/b/package.json"]);
  test("recognizes the final verify report after the installer exits", () => {
    expect(
      classifyTrainFailure({
        steps: [gates, { ...verify, log: `${log}\n${report}\n` }],
        batches: [one, two, manifest],
      }),
    ).toMatchObject({ kind: "split", batchId: "4" });
  });

  test.each([
    { name: "train-gates", tail: report },
    { name: "verify", tail: `${report}\n${report}` },
    { name: "verify", tail: report.replace("verify", "lint") },
    { name: "verify", tail: `other output\n${report}` },
    { name: "verify", tail: `${report}\nFailed: check` },
  ])("rejects ambiguous output from $name ($tail)", ({ name, tail }) => {
    expect(
      classifyTrainFailure({
        steps: [gates, { name, exitCode: 1, log: `${log}\n${tail}` }],
        batches: [one, two, manifest],
      }).kind,
    ).toBe("bisect");
  });

  const stack = {
    batchId: "5",
    members: [
      { pr: 5, files: ["bun.lock"] },
      { pr: 6, files: ["bun.lock", "package.json"] },
    ],
  };

  test.each([
    { side: "odd right", batches: [one, two, manifest], later: "4" },
    { side: "left", batches: [manifest, two, one, three], later: "2" },
    { side: "stack first", batches: [one, stack, manifest], later: "4" },
    {
      side: "stack second",
      batches: [one, three, two, stack, batch("7", [])],
      later: "5",
    },
  ])(
    "separates the later batch when halving keeps both together ($side)",
    ({ batches, later }) => {
      const verdict = classifyTrainFailure({ steps: [gates, verify], batches });
      expect(verdict).toMatchObject({
        kind: "split",
        batchId: later,
        evidence: expect.stringContaining("halving"),
      });
    },
  );

  test.each([
    {
      reason: "halving already separates the changes",
      batches: [two, one, manifest],
    },
    {
      reason: "a stack across from a singleton",
      batches: [one, stack, two, three],
    },
    { reason: "three input batches", batches: [two, manifest, one, stack] },
    {
      reason: "two candidates plus unknown files",
      batches: [batch("1", null), two, manifest],
    },
    {
      reason: "a repeated batch",
      batches: [one, two, { ...manifest, batchId: "2" }],
    },
    {
      reason: "a repeated PR",
      batches: [one, two, { ...manifest, members: two.members }],
    },
    {
      reason: "no candidate",
      batches: [
        one,
        batch("2", ["docs/package.json.md", "test/bun.lock"]),
        three,
      ],
    },
    { reason: "unknown files", batches: [batch("1", null), two, three] },
    {
      reason: "missing members",
      batches: [one, two, { batchId: "3", members: [] }],
    },
    { reason: "a pair", batches: [one, two] },
    { reason: "a singleton", batches: [two] },
  ])("does not suggest a split for $reason", ({ batches }) => {
    expect(classifyTrainFailure({ steps: [gates], batches }).kind).toBe(
      "bisect",
    );
  });

  test.each([
    { reason: "no gate failure", steps: [verify] },
    { reason: "different exit", steps: [{ ...gates, exitCode: 137 }] },
    { reason: "truncated output", steps: [{ ...gates, log: ERROR }] },
    {
      reason: "unrelated failure",
      steps: [gates, { ...verify, log: "error: disk full" }],
    },
    {
      reason: "ambiguous error",
      steps: [{ ...gates, log: "error: other\n" + log }],
    },
    { reason: "quoted error", steps: [{ ...gates, log: "echo " + log }] },
    {
      reason: "successful install",
      steps: [{ ...gates, log: log.replace('exitCode":1', 'exitCode":0') }],
    },
    {
      reason: "subsequent task",
      steps: [{ ...gates, log: log + "\nFailed: check" }],
    },
  ])("falls back to bisection for $reason", ({ steps }) => {
    for (const batches of [
      [one, two, three],
      [one, two, manifest],
    ])
      expect(classifyTrainFailure({ steps, batches }).kind).toBe("bisect");
  });
});
