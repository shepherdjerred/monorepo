import { stepCountIs, ToolLoopAgent } from "ai";
import { generateValidatedObject } from "@shepherdjerred/llm-runtime";
import type {
  FleetEnvironment,
  FleetObserver,
  FleetTelemetry,
  WorkerRunner,
} from "#domain/ports.ts";
import {
  createMasterTools,
  type MasterControllerTools,
} from "./master-tools.ts";
import {
  WorkerResultSchema,
  type PrState,
  type WorkerResult,
} from "#domain/schemas.ts";
import type { FleetStore } from "#domain/state.ts";
import type { RunEventCorrelation, RunEventKind } from "#domain/run-events.ts";
import { createWorkerTools } from "#workers/tools.ts";
import { runRecordedWorkerAttempt } from "#runtime/recorded-worker-attempt.ts";
import {
  captureTelemetryOperation,
  isTelemetryCaptureError,
  withCorrelatedTrace,
} from "#runtime/telemetry.ts";
import type { FleetModel } from "#domain/model-resolution.ts";

const MASTER_INSTRUCTIONS = `You are the conversational master for a deterministic PR fleet controller.
Use only the provided control-plane tools. Never claim a state you have not obtained
from fleet_status. You may change priority, pause/resume work, queue worker guidance,
or request a tick. Never weaken readiness, merge, close, or approve a PR.`;

const WORKER_INSTRUCTIONS = `You own one focused fix cycle for exactly one PR.
Refresh evidence first, choose one actionable blocker, preserve the PR's intent, and
use only the assigned worktree tools. If worktreeContext reports inherited work,
inspect_worktree_wip before editing or publishing. Continue it when every path and
commit clearly fits the PR, all WIP and commit evidence is complete, and the work
can be isolated; use request_operator_input when evidence is truncated or a
material ownership, intent, or destructive-history decision remains uncertain.
For every newly assigned worktree, and after its PR head changes, call
setup_worktree before run_local_command. If a command reports setup-required,
call setup_worktree next rather than retrying the command. Setup is serialized by
the controller, so a lease denial is a current blocker to report, not a reason to
try a different installation command.
After any controller mutation in an operator worktree, inspect its WIP again before
the next mutation or publication so concurrent operator edits are never assumed safe.
After requesting input, return waiting-for-answer with that request ID immediately.
Use run_local_command for any shell command needed in the assigned worktree; it
has the operator's full environment and is not restricted to a command allowlist.
Use the dedicated Git/WIP tools for inherited-work inspection and publication so
the controller can track branch state. Edit files with str_replace (exact-match,
the default) or write_file (full contents); after an exact-match miss, re-read the
file before retrying. If publication reports a formatting (oxfmt) path, use format_paths on
only those files and retry publication in the same cycle. If git-spice reports a
stale stack, use the restack tools before retrying publication. Never merge,
close, approve, suppress a gate, use blanket staging, or bypass hooks. Commit
scopes are package directory names or root, practice, archive, deps, ci, or
cooklang; never invent a tool or provider name as a scope. Return the required
structured result after one cycle; do not poll or sleep.`;

// Turn the tool-free finalizer result into a validated WorkerResult. Keep the
// explicit missing-object branch for fixture compatibility and legible errors.
export function coerceWorkerResult(result: {
  object?: unknown;
  text?: string;
}): WorkerResult {
  if (result.object === undefined) {
    const finalText = result.text?.trim();
    throw new Error(
      `Worker produced no structured result (the model ended its turn without emitting a WorkerResult, likely after exhausting its step budget)${
        finalText === undefined || finalText.length === 0
          ? ""
          : `. Final model text: ${finalText.slice(0, 500)}`
      }`,
    );
  }
  const parsed = WorkerResultSchema.parse(result.object);
  return parsed;
}

const NOOP_TELEMETRY: FleetTelemetry = {
  runId: "unrecorded-test-run",
  newId: (prefix) => `${prefix}-unrecorded`,
  traceId: () => "0".repeat(32),
  record: () => {
    // Test seam for callers that exercise lifecycle behavior without capture.
  },
};

type WorkerRunnerOptions = {
  telemetry?: FleetTelemetry;
};

type MasterOptions = {
  telemetry?: FleetTelemetry;
  onFatalError: (error: Error) => void;
  requestShutdown: () => void;
};

function signalIsAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

export class NativeWorkerRunner implements WorkerRunner {
  readonly #model: FleetModel;
  readonly #store: FleetStore;
  readonly #environment: FleetEnvironment;
  readonly #telemetry: FleetTelemetry;

  constructor(
    model: FleetModel,
    store: FleetStore,
    environment: FleetEnvironment,
    options: WorkerRunnerOptions = {},
  ) {
    this.#model = model;
    this.#store = store;
    this.#environment = environment;
    this.#telemetry = options.telemetry ?? NOOP_TELEMETRY;
  }

  async run(
    pr: PrState,
    signal: AbortSignal,
    tickId: string | undefined,
  ): Promise<WorkerResult> {
    const guidance = this.#store.takeGuidance(pr.identity.number);
    const prNumber = String(pr.identity.number);
    const generation = String(pr.agentGeneration);
    const prompt = `Work one cycle on PR #${prNumber}.
Current state: ${JSON.stringify(pr)}
Additional user guidance: ${guidance.length === 0 ? "none" : guidance.join("\n")}`;
    const modelTurnId = captureTelemetryOperation(
      "worker-turn correlation",
      () => this.#telemetry.newId("worker-turn"),
    );
    const traceId = captureTelemetryOperation("worker trace correlation", () =>
      this.#telemetry.traceId("worker", prNumber, generation, "1"),
    );
    // A W3C span ID is 16 hex characters; the recorder's trace IDs are 32, so
    // take a deterministic half for the synthetic parent this turn runs under.
    const traceSpanId = captureTelemetryOperation(
      "worker trace span correlation",
      () =>
        this.#telemetry
          .traceId("worker-span", prNumber, generation, "1")
          .slice(0, 16),
    );
    const correlation = {
      traceId,
      ...(tickId === undefined ? {} : { tickId }),
      prNumber: pr.identity.number,
      headSha: pr.identity.headSha,
      generation: pr.agentGeneration,
      modelTurnId,
    };
    const agent = new ToolLoopAgent({
      id: `pr-${prNumber}-g${generation}`,
      instructions: WORKER_INSTRUCTIONS,
      model: this.#model.languageModel,
      tools: createWorkerTools(pr, this.#store, this.#environment, {
        signal,
        telemetry: this.#telemetry,
        parentCorrelation: () => correlation,
      }),
      stopWhen: stepCountIs(20),
      ...this.#model.runtime.callOptions({
        workload: "pr-fleet.worker.tool-loop",
        model: this.#model.id,
        sessionId: `${this.#telemetry.runId}:${prNumber}:${generation}`,
        traceContext: { traceId },
      }),
    });
    // Every model and tool span this turn emits inherits the correlation trace
    // ID, so the dashboard can join them to this PR's transcript.
    const outcome = await withCorrelatedTrace(
      { traceId, spanId: traceSpanId },
      () =>
        runRecordedWorkerAttempt({
          attempt: 1,
          prompt,
          telemetry: this.#telemetry,
          correlation,
          run: async () => {
            const result = await agent.generate({
              prompt,
              abortSignal: signal,
            });
            const evidenceJson = JSON.stringify(
              result.steps.map((step) => ({
                text: step.text,
                toolCalls: step.toolCalls,
                toolResults: step.toolResults,
                finishReason: step.finishReason,
              })),
            );
            const evidence =
              evidenceJson.length <= 120_000
                ? evidenceJson
                : `${evidenceJson.slice(0, 30_000)}\n...[bounded]...\n${evidenceJson.slice(-90_000)}`;
            const finalized = await generateValidatedObject(
              this.#model.runtime,
              {
                model: this.#model.id,
                schema: WorkerResultSchema,
                schemaName: "pr_fleet_worker_result",
                system:
                  "Produce the final PR Fleet WorkerResult using only the recorded tool-loop evidence. Do not call tools, invent effects, or claim publication that is absent from evidence.",
                prompt: `${prompt}\n\nRecorded tool-loop evidence:\n${evidence}`,
                workload: "pr-fleet.worker.finalize",
                sessionId: `${this.#telemetry.runId}:${prNumber}:${generation}`,
                traceContext: { traceId },
                abortSignal: signal,
              },
            );
            return coerceWorkerResult({ object: finalized.object });
          },
        }),
    );
    if (outcome.status === "completed") {
      return outcome.result;
    }
    throw outcome.error;
  }
}

/** The minimal shape of a streamed master turn the drain loop consumes. */
type MasterTurnStream = { textStream: AsyncIterable<string> };

export class FleetMaster {
  readonly #model: FleetModel;
  readonly #tools: ReturnType<typeof createMasterTools>;
  readonly #observer: FleetObserver;
  readonly #history: string[] = [];
  readonly #queue: string[] = [];
  readonly #abort = new AbortController();
  readonly #telemetry: FleetTelemetry;
  readonly #onFatalError: (error: Error) => void;
  #drain: Promise<void> | null = null;
  #stopped = false;
  #activeTurnCorrelation: RunEventCorrelation | null = null;

  constructor(
    model: FleetModel,
    controller: MasterControllerTools,
    observer: FleetObserver,
    options: MasterOptions,
  ) {
    this.#observer = observer;
    this.#model = model;
    this.#telemetry = options.telemetry ?? NOOP_TELEMETRY;
    this.#onFatalError = options.onFatalError;
    this.#tools = createMasterTools(
      controller,
      {
        telemetry: this.#telemetry,
        correlation: () => this.#activeTurnCorrelation ?? {},
      },
      options.requestShutdown,
    );
  }

  send(message: string): void {
    // After shutdown, drop steering rather than starting a fresh remote turn.
    if (this.#stopped) {
      return;
    }
    this.#queue.push(message);
    this.#drain ??= this.#runDrain();
  }

  #newId(prefix: string): string {
    return captureTelemetryOperation(`${prefix} correlation`, () =>
      this.#telemetry.newId(prefix),
    );
  }

  #traceId(...parts: string[]): string {
    return captureTelemetryOperation("master trace correlation", () =>
      this.#telemetry.traceId(...parts),
    );
  }

  #record(
    kind: RunEventKind,
    payload: Record<string, unknown>,
    correlation: RunEventCorrelation,
  ): void {
    captureTelemetryOperation(kind, () => {
      this.#telemetry.record(kind, payload, correlation);
    });
  }

  #reportCaptureFailure(error: Error): void {
    this.#activeTurnCorrelation = null;
    this.#stopped = true;
    this.#abort.abort();
    this.#onFatalError(error);
  }

  // Stream one master turn's text. A protected seam so tests can drive the
  // shutdown lifecycle without a live model; production threads the abort signal
  // into the model call so a shutdown actually cancels the remote turn.
  protected streamTurn(
    prompt: string,
    signal: AbortSignal,
    traceId?: string,
  ): Promise<MasterTurnStream> {
    const agent = new ToolLoopAgent({
      id: "pr-fleet-master",
      instructions: MASTER_INSTRUCTIONS,
      model: this.#model.languageModel,
      tools: this.#tools,
      stopWhen: stepCountIs(12),
      ...this.#model.runtime.callOptions({
        workload: "pr-fleet.master",
        model: this.#model.id,
        sessionId: this.#telemetry.runId,
        ...(traceId === undefined ? {} : { traceContext: { traceId } }),
      }),
    });
    return agent.stream({ prompt, abortSignal: signal });
  }

  async #runSingleTurn(
    queued: readonly string[],
    turnState: { response: string },
  ): Promise<boolean> {
    const prompt = [
      "Conversation so far:",
      ...this.#history.slice(-20),
      "New user messages:",
      ...queued.map((item) => `user: ${item}`),
    ].join("\n");
    const modelTurnId = this.#newId("master-turn");
    const traceId = this.#traceId("master", modelTurnId);
    const correlation = { traceId, modelTurnId };
    this.#activeTurnCorrelation = correlation;
    turnState.response = "";
    this.#record(
      "master.turn.started",
      { prompt, messages: queued },
      correlation,
    );
    const output = await this.streamTurn(prompt, this.#abort.signal, traceId);
    for await (const text of output.textStream) {
      turnState.response += text;
      this.#observer.onMasterText(text);
    }
    if (signalIsAborted(this.#abort.signal)) {
      this.#record(
        "master.turn.failed",
        { aborted: true, response: turnState.response },
        correlation,
      );
      this.#activeTurnCorrelation = null;
      return false;
    }
    for (const item of queued) {
      this.#history.push(`user: ${item}`);
    }
    this.#history.push(`assistant: ${turnState.response}`);
    this.#record("master.text", { text: turnState.response }, correlation);
    this.#record(
      "master.turn.completed",
      { response: turnState.response },
      correlation,
    );
    this.#activeTurnCorrelation = null;
    return true;
  }

  #handleDrainError(error: unknown, activeResponse: string): void {
    if (isTelemetryCaptureError(error)) {
      this.#reportCaptureFailure(
        error instanceof Error ? error : new Error(String(error)),
      );
      return;
    }
    try {
      this.#record(
        "master.turn.failed",
        {
          aborted: this.#abort.signal.aborted,
          error: error instanceof Error ? error.message : String(error),
          response: activeResponse,
        },
        this.#activeTurnCorrelation ?? {},
      );
    } catch (captureError) {
      if (isTelemetryCaptureError(captureError)) {
        this.#reportCaptureFailure(
          captureError instanceof Error
            ? captureError
            : new Error(String(captureError)),
        );
        return;
      }
      throw captureError;
    }
    this.#activeTurnCorrelation = null;
    // An abort during shutdown is expected, not a failure to report.
    if (!this.#abort.signal.aborted) {
      this.#observer.onChange(
        `master turn failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async #runDrain(): Promise<void> {
    const turnState = { response: "" };
    try {
      while (this.#queue.length > 0 && !this.#abort.signal.aborted) {
        const queued = this.#queue.splice(0);
        if (!(await this.#runSingleTurn(queued, turnState))) {
          break;
        }
      }
    } catch (error) {
      this.#handleDrainError(error, turnState.response);
    } finally {
      this.#drain = null;
      // A message enqueued during the final await starts a fresh drain — unless
      // we are shutting down, in which case the queue is intentionally dropped.
      if (this.#queue.length > 0 && !this.#abort.signal.aborted) {
        this.#drain = this.#runDrain();
      }
    }
  }

  // Abort any in-flight master turn AND await its settlement, so the remote
  // model turn cannot keep emitting output or invoking controller tools after
  // shutdown has been reported, nor delay process exit. Idempotent.
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#abort.abort();
    // #runDrain swallows its own errors, so awaiting it never rejects.
    while (this.#drain !== null) {
      const pending = this.#drain;
      await pending;
      if (this.#drain === pending) {
        this.#drain = null;
      }
    }
  }
}
