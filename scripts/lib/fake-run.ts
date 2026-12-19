/**
 * Test double for `./run.ts`: `git ls-files` answers with `fakeRun.trackedFiles`
 * and every other command is recorded in `fakeRun.commands` instead of spawned.
 * Use as `vi.mock("../lib/run.ts", () => import("../lib/fake-run.ts"))`.
 */
import type { RunResult } from "./run.ts";

export const fakeRun: { trackedFiles: string[]; commands: string[][] } = {
  trackedFiles: [],
  commands: [],
};

export function resetFakeRun(): void {
  fakeRun.trackedFiles = [];
  fakeRun.commands = [];
}

export function run(command: string[]): Promise<RunResult> {
  if (command[0] === "git") {
    return Promise.resolve({
      stdout: fakeRun.trackedFiles.map((file) => `${file}\0`).join(""),
      stderr: "",
      exitCode: 0,
    });
  }
  fakeRun.commands.push(command);
  return Promise.resolve({ stdout: "", stderr: "", exitCode: 0 });
}
