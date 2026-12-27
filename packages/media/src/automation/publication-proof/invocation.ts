import { FileGuardError, type FileContext } from "#automation/files/types.ts";
import type {
  PreparedSubtitleLineages,
  PublicationDependencies,
} from "./subtitle-lineage.ts";

export type PublicationExecution =
  NonNullable<FileContext["publicationExecution"]> extends () => infer Execution
    ? Execution
    : never;
export type PublicationContext = FileContext & {
  execution: PublicationExecution;
  preparedSubtitleLineages?: PreparedSubtitleLineages;
  publicationDependencies?: PublicationDependencies;
};

/** Capture once at entry, binding the activity cancellation signal and heartbeat. */
export function capturePublicationExecution(
  factory: () => {
    readonly signal: AbortSignal;
    checkpoint: (phase: string) => Promise<void>;
  },
  phase: string,
): PublicationExecution {
  const execution = factory();
  return {
    signal: execution.signal,
    checkpoint: () => execution.checkpoint(phase),
  };
}

export function publicationInvocation(
  context: FileContext,
  execution: PublicationExecution,
): PublicationContext {
  execution.signal.throwIfAborted();
  return {
    ...context,
    execution,
    checkpoint: async (phase) => {
      execution.signal.throwIfAborted();
      await context.checkpoint(phase);
      await execution.checkpoint();
      execution.signal.throwIfAborted();
    },
  };
}

export function requirePublicationExecution(
  execution: PublicationExecution | undefined,
): PublicationExecution {
  if (execution === undefined)
    throw new FileGuardError("publication_execution_context_missing");
  execution.signal.throwIfAborted();
  return execution;
}

export function assertPublicationActive(context: PublicationContext): void {
  context.execution.signal.throwIfAborted();
}

/** The abort check an effect keeps after its transaction captured the locks. */
export function publicationActiveGuard(context: PublicationContext) {
  assertPublicationActive(context);
  return () => {
    assertPublicationActive(context);
  };
}
