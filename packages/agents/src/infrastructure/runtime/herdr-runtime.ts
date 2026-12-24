import { z } from "zod";
import {
  RuntimeWorkerConfigSchema,
  type DeliverGuidanceInput,
  type DeliverGuidanceResult,
  type ExecutionRuntime,
  type RuntimeWorkerConfig,
  type StartRunInput,
  type StartRunResult,
  type TakeOverInput,
  type TakeOverResult,
  type WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import {
  defaultCommandRunner,
  type CommandRunOptions,
  type CommandRunResult,
  type CommandRunner,
} from "#infrastructure/runtime/command-runner.ts";
import {
  commandError,
  probeHerdrWorkers,
  qualifySessionRef,
  unreachableProbe,
} from "#infrastructure/runtime/herdr-probe-parse.ts";
import {
  buildRemoteStartArgv,
  buildWorktreeRequest,
  formatGuidanceMessage,
  parseStartRunOutcome,
} from "#infrastructure/runtime/herdr-start-codec.ts";

const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const DEFAULT_START_RUN_TIMEOUT_MS = 180_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 15_000;
const RuntimeWorkersArraySchema = z.array(RuntimeWorkerConfigSchema);

export type HerdrExecutionRuntimeOptions = {
  readonly runner?: CommandRunner | undefined;
  readonly hcBinary?: string | undefined;
  readonly sshConfigPath?: string | undefined;
  readonly probeTimeoutMs?: number | undefined;
  readonly startRunTimeoutMs?: number | undefined;
  readonly commandTimeoutMs?: number | undefined;
  readonly now?: (() => Date) | undefined;
};

function failedStartRun(error: string): StartRunResult {
  return {
    ok: false,
    sessionRef: null,
    workspaceRef: null,
    branch: null,
    worktreePath: null,
    error,
  };
}

export function parseRuntimeWorkersEnv(
  raw: string | undefined,
): readonly RuntimeWorkerConfig[] {
  if (raw === undefined || raw.trim().length === 0) return [];
  const parsedJson: unknown = JSON.parse(raw);
  return RuntimeWorkersArraySchema.parse(parsedJson);
}

export class HerdrExecutionRuntime implements ExecutionRuntime {
  readonly kind = "herdr";
  private readonly runner: CommandRunner;
  private readonly hcBinary: string;
  private readonly sshConfigPath: string | undefined;
  private readonly probeTimeoutMs: number;
  private readonly startRunTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly now: () => Date;

  constructor(options?: HerdrExecutionRuntimeOptions) {
    this.runner = options?.runner ?? defaultCommandRunner;
    this.hcBinary = options?.hcBinary ?? "hc";
    this.sshConfigPath = options?.sshConfigPath;
    this.probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.startRunTimeoutMs =
      options?.startRunTimeoutMs ?? DEFAULT_START_RUN_TIMEOUT_MS;
    this.commandTimeoutMs =
      options?.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.now = options?.now ?? (() => new Date());
  }

  private async runSafe(
    argv: readonly string[],
    options?: CommandRunOptions,
  ): Promise<CommandRunResult> {
    try {
      return await this.runner(argv, options);
    } catch (error) {
      const stderr = error instanceof Error ? error.message : String(error);
      return { exitCode: 1, stdout: "", stderr };
    }
  }

  probeWorkers(
    workers: readonly RuntimeWorkerConfig[],
  ): Promise<readonly WorkerProbeResult[]> {
    return probeHerdrWorkers(
      {
        hcBinary: this.hcBinary,
        sshConfigPath: this.sshConfigPath,
        probeTimeoutMs: this.probeTimeoutMs,
        runSafe: (argv, options) => this.runSafe(argv, options),
      },
      workers,
      this.now().toISOString(),
    );
  }

  async startRun(input: StartRunInput): Promise<StartRunResult> {
    const repoRoot = input.repoRoot ?? input.worker.repoRoot;
    if (repoRoot === undefined || repoRoot.trim().length === 0) {
      return failedStartRun("worker repoRoot is required to start a run");
    }
    const request = buildWorktreeRequest(input, repoRoot);
    const argv = buildRemoteStartArgv(
      this.hcBinary,
      input.worker,
      request,
      this.startRunTimeoutMs / 1000,
    );
    const result = await this.runSafe(argv, {
      timeoutMs: this.startRunTimeoutMs,
    });
    return parseStartRunOutcome(
      input.worker.id,
      result.exitCode,
      result.stdout,
      result.stderr,
    );
  }

  async deliverGuidance(
    input: DeliverGuidanceInput,
  ): Promise<DeliverGuidanceResult> {
    const target = qualifySessionRef(input.worker.id, input.sessionRef);
    const message = formatGuidanceMessage(input);
    const result = await this.runSafe(
      [this.hcBinary, "send", target, "--", message],
      { timeoutMs: this.commandTimeoutMs },
    );
    return result.exitCode === 0
      ? { delivered: true, error: null }
      : { delivered: false, error: commandError(result, "hc send") };
  }

  async takeOver(input: TakeOverInput): Promise<TakeOverResult> {
    const target = qualifySessionRef(input.worker.id, input.sessionRef);
    const result = await this.runSafe(
      [this.hcBinary, "label", target, "agent.initiator=human"],
      { timeoutMs: this.commandTimeoutMs },
    );
    return result.exitCode === 0
      ? { ok: true, error: null }
      : { ok: false, error: commandError(result, "hc label") };
  }
}

export class NoopExecutionRuntime implements ExecutionRuntime {
  readonly kind = "noop";
  private readonly now: () => Date;

  constructor(options?: { readonly now?: (() => Date) | undefined }) {
    this.now = options?.now ?? (() => new Date());
  }

  probeWorkers(
    workers: readonly RuntimeWorkerConfig[],
  ): Promise<readonly WorkerProbeResult[]> {
    const checkedAt = this.now().toISOString();
    return Promise.resolve(
      workers.map((w) =>
        unreachableProbe(w.id, checkedAt, "noop runtime configured"),
      ),
    );
  }

  startRun(): Promise<StartRunResult> {
    return Promise.resolve(failedStartRun("noop runtime cannot start runs"));
  }

  deliverGuidance(): Promise<DeliverGuidanceResult> {
    return Promise.resolve({
      delivered: false,
      error: "noop runtime cannot deliver guidance",
    });
  }

  takeOver(): Promise<TakeOverResult> {
    return Promise.resolve({
      ok: false,
      error: "noop runtime cannot take over sessions",
    });
  }
}
