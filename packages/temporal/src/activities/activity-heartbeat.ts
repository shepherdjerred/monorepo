type ActivityHeartbeatContext<Progress> = {
  cancellationSignal: AbortSignal;
  heartbeat: (details: Progress) => void;
};

export type PeriodicHeartbeatOptions = {
  readonly heartbeat: () => void;
  readonly intervalMs: number;
  readonly immediate?: boolean;
};

const NEVER_ABORTED_SIGNAL = new AbortController().signal;

async function runWithPeriodicHeartbeat<Result>(
  options: PeriodicHeartbeatOptions,
  operation: (hooks: {
    signal: AbortSignal;
    onProgress: (progress: unknown) => void;
  }) => Promise<Result>,
): Promise<Result> {
  if (options.immediate === true) {
    options.heartbeat();
  }
  const timer = setInterval(options.heartbeat, options.intervalMs);
  try {
    return await operation({
      signal: NEVER_ABORTED_SIGNAL,
      onProgress: () => {
        // Periodic heartbeat mode does not track structured stage progress.
      },
    });
  } finally {
    clearInterval(timer);
  }
}

async function runWithStructuredHeartbeat<
  Result,
  Progress extends { stage: string },
>(
  context: ActivityHeartbeatContext<Progress>,
  operation: (hooks: {
    signal: AbortSignal;
    onProgress: (progress: Progress) => void;
  }) => Promise<Result>,
  initialProgress: Progress,
  heartbeatEveryProgress: boolean,
): Promise<Result> {
  const heartbeatFailure = new AbortController();
  const signal = AbortSignal.any([
    context.cancellationSignal,
    heartbeatFailure.signal,
  ]);
  let progress = initialProgress;
  const heartbeat = (): void => {
    if (signal.aborted) return;
    try {
      context.heartbeat(progress);
    } catch (error: unknown) {
      heartbeatFailure.abort(error);
    }
  };
  const onProgress = (next: Progress): void => {
    signal.throwIfAborted();
    const changedStage = next.stage !== progress.stage;
    progress = next;
    if (changedStage || heartbeatEveryProgress) heartbeat();
    signal.throwIfAborted();
  };
  signal.throwIfAborted();
  heartbeat();
  const interval = setInterval(heartbeat, 30_000);
  try {
    signal.throwIfAborted();
    const result = await operation({ signal, onProgress });
    signal.throwIfAborted();
    return result;
  } finally {
    clearInterval(interval);
  }
}

/**
 * Heartbeat a long Activity periodically (either with structured stage progress
 * and cancellation propagation, or with a fixed-interval callback) and always
 * clear the timer in `finally`.
 */
export async function withActivityHeartbeat<
  Result,
  Progress extends { stage: string } = { stage: string },
>(
  contextOrOptions:
    | ActivityHeartbeatContext<Progress>
    | PeriodicHeartbeatOptions,
  operation: (hooks: {
    signal: AbortSignal;
    onProgress: (progress: Progress) => void;
  }) => Promise<Result>,
  initialProgress?: Progress,
  heartbeatEveryProgress = false,
): Promise<Result> {
  if ("intervalMs" in contextOrOptions) {
    return runWithPeriodicHeartbeat(contextOrOptions, operation);
  }
  if (initialProgress === undefined) {
    throw new Error(
      "withActivityHeartbeat requires initialProgress when called with an Activity context",
    );
  }
  return runWithStructuredHeartbeat(
    contextOrOptions,
    operation,
    initialProgress,
    heartbeatEveryProgress,
  );
}
