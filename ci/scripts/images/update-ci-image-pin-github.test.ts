import { beforeEach, expect, test, vi } from "vitest";
import type { run } from "../../../scripts/lib/run.ts";
import { ciImageDefinition } from "./build-ci-image-core.ts";
import {
  deferReadyPromotion,
  openOrUpdatePullRequest,
  retireStalePromotion,
} from "./update-ci-image-pin-github.ts";

const { execute, submitProducer } = vi.hoisted(() => ({
  execute: vi.fn<typeof run>(),
  submitProducer: vi.fn<() => Promise<boolean>>(),
}));
vi.mock("../../../scripts/lib/run.ts", () => ({ run: execute }));
vi.mock("../../../scripts/lib/merge/producer.ts", () => ({ submitProducer }));
const sha = "a".repeat(40);
const readyPr = { number: 12, isDraft: false, headRefOid: sha };
const options = {
  cloneDir: "/tmp/isolated-pin-fixture",
  definition: ciImageDefinition("ci-base"),
  env: {},
  expectedRemoteSha: sha,
  state: {
    schema: "ci-image-pin-state/v1" as const,
    image: "ci-base" as const,
    buildNumber: 12,
    sourceCommit: sha,
    sourceFingerprint: "a".repeat(64),
    digest: `sha256:${"b".repeat(64)}`,
  },
};
beforeEach(() => {
  execute.mockReset();
  submitProducer.mockReset();
  submitProducer.mockResolvedValue(true);
});
function readyPromotion(autoMerge: boolean): void {
  execute.mockImplementation((command = []) =>
    Promise.resolve({
      exitCode: 0,
      stderr: "",
      stdout: command.includes("list")
        ? JSON.stringify([{ number: 12, isDraft: false, headRefOid: sha }])
        : command.includes("view")
          ? String(autoMerge)
          : "",
    }),
  );
}
test("ready promotion PRs with auto-merge are neither pushed nor retired", async () => {
  readyPromotion(true);
  expect(await openOrUpdatePullRequest(options)).toBeUndefined();
  await retireStalePromotion(options);
  const commands = execute.mock.calls.map((call) => call[0]);
  expect(commands).toHaveLength(4);
  for (const command of commands) {
    expect(command.includes("list") || command.includes("view")).toBe(true);
  }
});
test("a ready promotion missing auto-merge submits to Merge before deferring", async () => {
  readyPromotion(false);
  expect(await deferReadyPromotion(readyPr, {})).toBe(true);
  expect(submitProducer).toHaveBeenCalledWith({
    producer: "ci-image-pin",
    pr: "12",
    githubToken: undefined,
    headSha: sha,
  });
  const commands = execute.mock.calls.map((call) => call[0]);
  expect(commands.some((command) => command.includes("merge"))).toBe(false);
  expect(commands.some((command) => command.includes("push"))).toBe(false);
});
test("draft promotions are not deferred", async () => {
  expect(await deferReadyPromotion({ ...readyPr, isDraft: true }, {})).toBe(
    false,
  );
  expect(await deferReadyPromotion(undefined, {})).toBe(false);
  expect(execute).not.toHaveBeenCalled();
});
test("a moved draft head rejects a stale update before push", async () => {
  execute.mockResolvedValue({
    exitCode: 0,
    stderr: "",
    stdout: JSON.stringify([
      { number: 12, isDraft: true, headRefOid: "b".repeat(40) },
    ]),
  });
  await expect(openOrUpdatePullRequest(options)).rejects.toThrow(
    "ready or changed",
  );
  expect(execute).toHaveBeenCalledTimes(1);
});
test("new promotion PRs are ready and submitted to Merge", async () => {
  const outputs = ["[]", "", "", "", "12", sha];
  execute.mockImplementation(() =>
    Promise.resolve({
      exitCode: 0,
      stderr: "",
      stdout: outputs.shift() ?? "unexpected",
    }),
  );
  expect(await openOrUpdatePullRequest(options)).toBe(options.state);
  const commands = execute.mock.calls.map((call) => call[0]);
  expect(commands.find((command) => command.includes("create"))).not.toContain(
    "--draft",
  );
  expect(submitProducer).toHaveBeenCalledWith({
    producer: "ci-image-pin",
    pr: "12",
    githubToken: undefined,
    headSha: sha,
  });
  expect(commands.some((command) => command.includes("merge"))).toBe(false);
  expect(commands.find((command) => command.includes("push"))).toContain(
    `--force-with-lease=refs/heads/${options.definition.branch}:${sha}`,
  );
});
