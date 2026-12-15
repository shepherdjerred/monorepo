import type { FleetObserver } from "@shepherdjerred/pr-fleet-controller/src/domain/ports.ts";
import {
  PrIdentitySchema,
  ReadinessEvidenceSchema,
  type PrIdentity,
  type ReadinessEvidence,
  type FleetSnapshot,
} from "@shepherdjerred/pr-fleet-controller/src/domain/schemas.ts";
import { RunRecorder } from "@shepherdjerred/pr-fleet-controller/src/bundle/run-recorder.ts";
import {
  loadRunBundle,
  replayRunBundle,
} from "@shepherdjerred/pr-fleet-controller/src/replay/run-inspection.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const STANDARD_REPLAY_OPTIONS = {
  currentControllerVersion: "0.1.0",
  allowVersionMismatch: false,
} as const;

export class RecordingObserver implements FleetObserver {
  readonly snapshots: FleetSnapshot[] = [];
  readonly changes: string[] = [];
  readonly masterText: string[] = [];

  onSnapshot(snapshot: FleetSnapshot): void {
    this.snapshots.push(snapshot);
  }

  onChange(change: string): void {
    this.changes.push(change);
  }

  onMasterText(text: string): void {
    this.masterText.push(text);
  }
}

export const emptyFleetSnapshot: FleetSnapshot = {
  open: 0,
  green: 0,
  active: 0,
  queued: 0,
  pending: 0,
  waiting: 0,
  paused: 0,
  prs: [],
};

export class TemporaryDirectoryOwner {
  readonly #directories: string[] = [];

  async create(prefix: string): Promise<string> {
    const directory = await mkdtemp(path.join(tmpdir(), prefix));
    this.#directories.push(directory);
    return directory;
  }

  own(directory: string): void {
    this.#directories.push(directory);
  }

  async cleanup(): Promise<void> {
    await Promise.all(
      this.#directories
        .splice(0)
        .map((directory) => rm(directory, { recursive: true, force: true })),
    );
  }
}

export async function createRunRecorder(
  directories: TemporaryDirectoryOwner,
  prefix: string,
  secretValues: readonly string[] = [],
): Promise<RunRecorder> {
  const stateDirectory = await directories.create(prefix);
  return RunRecorder.create({
    stateDirectory,
    controllerVersion: "0.1.0",
    controllerCommit: "a".repeat(40),
    controllerSourceDirty: false,
    controllerSourceFingerprint: "b".repeat(64),
    model: "openai/gpt-5.6-terra",
    repository: "example/repository",
    checkout: "/tmp/checkout",
    worktreeRoot: "/tmp/worktrees",
    maxWorkers: 2,
    secretValues,
  });
}

export function identity(
  number: number,
  overrides: Partial<PrIdentity> = {},
): PrIdentity {
  return PrIdentitySchema.parse({
    number,
    title: `PR ${String(number)}`,
    url: `https://github.com/shepherdjerred/monorepo/pull/${String(number)}`,
    draft: false,
    author: "author",
    labels: [],
    headRefName: `feature/pr-${String(number)}`,
    headSha: String(number).padStart(40, "a").slice(-40),
    baseRefName: "main",
    crossRepository: false,
    maintainerCanModify: true,
    ...overrides,
  });
}

export function evidence(
  pr: PrIdentity,
  overrides: Partial<ReadinessEvidence> = {},
): ReadinessEvidence {
  return ReadinessEvidenceSchema.parse({
    headSha: pr.headSha,
    checks: [
      {
        name: "ci/woodpecker/pr",
        state: "SUCCESS",
        bucket: "pass",
        link: "https://woodpecker.sjer.red/repos/1/pipeline/1",
      },
    ],
    ciCurrentHead: true,
    ciFailure: null,
    conflict: false,
    reviewFindings: [],
    hostedReviewComplete: true,
    hardFailureFingerprint: null,
    reviewFingerprint: null,
    ...overrides,
  });
}

export async function finalizeCompletedRun(
  recorder: RunRecorder,
  snapshot: FleetSnapshot = emptyFleetSnapshot,
): Promise<void> {
  recorder.record("shutdown.started", { activeWorkers: 0 });
  recorder.record("shutdown.completed", { snapshot });
  await recorder.finalize("completed", snapshot);
}

export async function finalizeAndReplay(
  recorder: RunRecorder,
  snapshot: FleetSnapshot = emptyFleetSnapshot,
) {
  await finalizeCompletedRun(recorder, snapshot);
  const bundle = await loadRunBundle(recorder.paths.runDirectory);
  return () => replayRunBundle(bundle, STANDARD_REPLAY_OPTIONS);
}

export function recordCompletedStartupTick(
  recorder: RunRecorder,
  tickId: string,
  snapshot: FleetSnapshot = emptyFleetSnapshot,
): void {
  recorder.record("tick.started", { trigger: "startup" }, { tickId });
  recorder.record("fleet.snapshot", { snapshot }, { tickId });
  recorder.record(
    "tick.completed",
    {
      report: {
        trigger: "startup",
        snapshot,
        changes: [],
        nextHeartbeatSeconds: 600,
      },
    },
    { tickId },
  );
}

export function recordLateCommandAfterShutdown(
  recorder: RunRecorder,
  scenario: string,
  snapshot: FleetSnapshot = emptyFleetSnapshot,
): void {
  const commandId = recorder.newId("command");
  recorder.record("run.started", { scenario });
  recorder.record("shutdown.started", { activeWorkers: 0 });
  recorder.record("shutdown.completed", { snapshot });
  recorder.record(
    "command.started",
    { executable: "git", args: ["status"] },
    { commandId },
  );
  recorder.record(
    "command.completed",
    { executable: "git", exitCode: 0 },
    { commandId },
  );
}

export function createGitWorktreeMustRun(options: {
  pr: PrIdentity;
  getLocalHead: () => string;
  onReset?: (target: string) => void;
  statusOutput?: string;
}): (executable: string, args: string[]) => Promise<string> {
  const { pr, getLocalHead, onReset, statusOutput } = options;
  const pullRef = `refs/remotes/pull/${String(pr.number)}/head`;
  return (executable: string, args: string[]): Promise<string> => {
    if (executable === "git" && args[0] === "rev-parse") {
      if (args[1] === "--abbrev-ref") {
        return Promise.resolve(`${pr.headRefName}\n`);
      }
      if (args[1] === pullRef) {
        return Promise.resolve(`${pr.headSha}\n`);
      }
      if (args[1] === "HEAD") {
        return Promise.resolve(`${getLocalHead()}\n`);
      }
    }
    if (
      statusOutput !== undefined &&
      executable === "git" &&
      args[0] === "status"
    ) {
      return Promise.resolve(statusOutput);
    }
    if (executable === "git" && args[0] === "reset") {
      onReset?.(args[2] ?? "");
    }
    return Promise.resolve("");
  };
}
