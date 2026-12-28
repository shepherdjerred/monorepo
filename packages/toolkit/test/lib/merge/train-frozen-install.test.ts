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

  test.each([
    {
      reason: "multiple batches",
      batches: [one, two, batch("3", ["package.json"])],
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
    expect(
      classifyTrainFailure({ steps, batches: [one, two, three] }).kind,
    ).toBe("bisect");
  });
});
