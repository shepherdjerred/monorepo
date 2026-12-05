import { expect, test, vi } from "vitest";
import { z } from "zod";
import { publishReleaseRefinement } from "./publish-release-refinement.ts";

const original = "a".repeat(40);
const refined = "b".repeat(40);
const input = {
  clone: "/tmp/refiner-fixture",
  body: "/tmp/body.md",
  expectedHead: original,
  env: {},
};
const pr = (isDraft: boolean, head = original) =>
  JSON.stringify([{ number: 42, isDraft, headRefOid: head }]);
const queuedExecute = (responses: string[]) => {
  const queue = [...responses];
  return vi.fn().mockImplementation(() =>
    Promise.resolve({
      stdout: queue.shift() ?? "unexpected",
      stderr: "",
      exitCode: 0,
    }),
  );
};
test("ready release PRs get no writes", async () => {
  const execute = vi
    .fn()
    .mockResolvedValue({ stdout: pr(false), stderr: "", exitCode: 0 });
  expect(await publishReleaseRefinement(input, execute)).toBe("deferred");
  expect(execute).toHaveBeenCalledTimes(1);
});
test.each([false, true])(
  "checks the draft again before body publication (ready=%s)",
  async (ready) => {
    const execute = queuedExecute([
      pr(true),
      refined,
      "",
      pr(!ready, refined),
      "",
    ]);
    expect(await publishReleaseRefinement(input, execute)).toBe(
      ready ? "deferred" : "published",
    );
    const commands = execute.mock.calls.map((call) =>
      z.array(z.string()).parse(call[0]),
    );
    expect(commands.find((command) => command.includes("push"))).toContain(
      `--force-with-lease=refs/heads/release-please--branches--main:${original}`,
    );
    expect(commands.some((command) => command.includes("edit"))).toBe(!ready);
  },
);
test("a moved draft fails before writing", async () => {
  const execute = vi
    .fn()
    .mockResolvedValue({ stdout: pr(true, refined), stderr: "", exitCode: 0 });
  await expect(publishReleaseRefinement(input, execute)).rejects.toThrow(
    "ready or changed",
  );
  expect(execute).toHaveBeenCalledTimes(1);
});

test("waits for GitHub PR headRefOid lag after push before editing body", async () => {
  const execute = queuedExecute([
    pr(true, original),
    refined,
    "",
    pr(true, original),
    pr(true, original),
    pr(true, refined),
    "",
  ]);
  const sleep = vi.fn().mockResolvedValue(undefined);
  expect(
    await publishReleaseRefinement(input, execute, {
      sleep,
      postPushPollAttempts: 5,
      postPushPollDelayMs: 25,
    }),
  ).toBe("published");
  expect(sleep).toHaveBeenCalledTimes(2);
  expect(sleep).toHaveBeenCalledWith(25);
  const commands = execute.mock.calls.map((call) =>
    z.array(z.string()).parse(call[0]),
  );
  expect(commands.some((command) => command.includes("edit"))).toBe(true);
});

test("fails immediately if another commit replaces the draft PR head during post-push poll", async () => {
  const concurrent = "c".repeat(40);
  const execute = queuedExecute([
    pr(true, original),
    refined,
    "",
    pr(true, concurrent),
  ]);
  const sleep = vi.fn().mockResolvedValue(undefined);
  await expect(
    publishReleaseRefinement(input, execute, {
      sleep,
      postPushPollAttempts: 5,
      postPushPollDelayMs: 25,
    }),
  ).rejects.toThrow(
    `Release PR head moved to unexpected commit ${concurrent} during publication (expected ${refined})`,
  );
  expect(sleep).not.toHaveBeenCalled();
});

test("fails with a diagnostic if GitHub PR headRefOid stays stale past poll limit", async () => {
  const execute = queuedExecute([
    pr(true, original),
    refined,
    "",
    pr(true, original),
    pr(true, original),
    pr(true, original),
  ]);
  const sleep = vi.fn().mockResolvedValue(undefined);
  await expect(
    publishReleaseRefinement(input, execute, {
      sleep,
      postPushPollAttempts: 3,
      postPushPollDelayMs: 25,
    }),
  ).rejects.toThrow(
    `Release PR headRefOid did not advance to pushed commit ${refined} after 3 polls (still ${original})`,
  );
  expect(sleep).toHaveBeenCalledTimes(2);
});
