import {
  UiHostActionSchema,
  UiNodeSchema,
  type UiHostAction,
  type UiNode,
} from "@shepherdjerred/iris-protocol/ui-nodes";
import { z } from "zod";
import { IRIS_SANDBOX_WORKER_SOURCE } from "#src/sandbox/worker-source.ts";

const DEFAULT_WATCHDOG_MS = 150;

const PlaybackStatusSchema = z.object({
  active: z.boolean(),
  fps: z.number(),
});

export type SandboxPlaybackStatus = z.infer<typeof PlaybackStatusSchema>;

export type SandboxEnvironment = {
  readonly theme?: "light" | "dark";
  readonly reducedMotion?: boolean;
};

const WorkerResponseSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("rendered"),
    requestId: z.string(),
    widgetId: z.string(),
    tree: UiNodeSchema,
    actions: z.array(UiHostActionSchema),
    playback: PlaybackStatusSchema.optional(),
  }),
  z.object({
    type: z.literal("error"),
    requestId: z.string(),
    widgetId: z.string(),
    error: z.string(),
  }),
]);

export type SandboxRenderOutcome =
  | {
      readonly ok: true;
      readonly tree: UiNode;
      readonly actions: readonly UiHostAction[];
      readonly playback: SandboxPlaybackStatus;
    }
  | { readonly ok: false; readonly error: string };

type PendingCall = {
  readonly resolve: (outcome: SandboxRenderOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

/**
 * Manages the dedicated zero-capability Web Worker that executes Intelligent UI
 * widget programs, enforcing a strict per-render watchdog timeout.
 */
export class IrisSandboxHost {
  private worker: Worker | null = null;
  private blobUrl: string | null = null;
  private readonly explicitWorkerUrl: string | null;
  private readonly pending = new Map<string, PendingCall>();
  private counter = 0;
  private readonly watchdogMs: number;

  constructor(
    options: {
      readonly watchdogMs?: number;
      readonly workerUrl?: string;
    } = {},
  ) {
    this.watchdogMs = options.watchdogMs ?? DEFAULT_WATCHDOG_MS;
    this.explicitWorkerUrl = options.workerUrl ?? null;
  }

  private ensureWorker(): Worker {
    if (this.worker !== null) return this.worker;
    let url = this.explicitWorkerUrl;
    if (url === null) {
      const blob = new Blob([IRIS_SANDBOX_WORKER_SOURCE], {
        type: "text/javascript",
      });
      this.blobUrl = URL.createObjectURL(blob);
      url = this.blobUrl;
    }
    const worker = new Worker(url);

    worker.addEventListener("message", (event: MessageEvent<unknown>) => {
      const parsed = WorkerResponseSchema.safeParse(event.data);
      if (!parsed.success) return;
      const entry = this.pending.get(parsed.data.requestId);
      if (entry === undefined) return;
      clearTimeout(entry.timer);
      this.pending.delete(parsed.data.requestId);
      if (parsed.data.type === "rendered") {
        entry.resolve({
          ok: true,
          tree: parsed.data.tree,
          actions: parsed.data.actions,
          playback: parsed.data.playback ?? { active: false, fps: 20 },
        });
      } else {
        entry.resolve({ ok: false, error: parsed.data.error });
      }
    });

    worker.addEventListener("error", () => {
      this.resetWorker("Widget sandbox crashed");
    });

    this.worker = worker;
    return worker;
  }

  private resetWorker(reason: string): void {
    if (this.worker !== null) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.blobUrl !== null) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, error: reason });
      this.pending.delete(id);
    }
  }

  private dispatch(
    payload: Record<string, unknown>,
  ): Promise<SandboxRenderOutcome> {
    this.counter += 1;
    const requestId = `req-${String(this.counter)}`;
    const worker = this.ensureWorker();

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        const msg = `Widget exceeded ${String(this.watchdogMs)} ms render budget`;
        this.resetWorker(msg);
        resolve({ ok: false, error: msg });
      }, this.watchdogMs);

      this.pending.set(requestId, { resolve, timer });
      worker.postMessage({ ...payload, requestId });
    });
  }

  loadProgram(
    widgetId: string,
    compiledCode: string,
    env: SandboxEnvironment = {},
  ): Promise<SandboxRenderOutcome> {
    return this.dispatch({
      type: "load",
      widgetId,
      compiledCode,
      ...(env.theme === undefined ? {} : { theme: env.theme }),
      ...(env.reducedMotion === undefined
        ? {}
        : { reducedMotion: env.reducedMotion }),
    });
  }

  invokeEvent(
    widgetId: string,
    handlerId: string,
    args: readonly unknown[],
  ): Promise<SandboxRenderOutcome> {
    return this.dispatch({ type: "event", widgetId, handlerId, args });
  }

  tick(widgetId: string, dtSeconds: number): Promise<SandboxRenderOutcome> {
    return this.dispatch({ type: "tick", widgetId, dtSeconds });
  }

  setEnvironment(
    widgetId: string,
    env: SandboxEnvironment,
  ): Promise<SandboxRenderOutcome> {
    return this.dispatch({
      type: "env",
      widgetId,
      ...(env.theme === undefined ? {} : { theme: env.theme }),
      ...(env.reducedMotion === undefined
        ? {}
        : { reducedMotion: env.reducedMotion }),
    });
  }

  resetWidget(widgetId: string): Promise<SandboxRenderOutcome> {
    return this.dispatch({ type: "reset", widgetId });
  }

  disposeWidget(widgetId: string): void {
    this.worker?.postMessage({ type: "dispose", widgetId });
  }

  dispose(): void {
    this.resetWorker("Sandbox disposed");
  }
}
