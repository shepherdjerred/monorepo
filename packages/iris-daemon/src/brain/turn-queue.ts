import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import type { RunHandle } from "#src/brain/runner-helpers.ts";
import { emitAssistantTurnStart } from "#src/brain/turn-step.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type TurnInput = {
  readonly session: SessionMeta;
  readonly parentUserMessageId: string;
  readonly modelId: string;
};
type StartedTurn = { readonly streamId: string; readonly messageId: string };
export type StartTurn = (input: TurnInput) => Promise<StartedTurn>;

export function createTurnQueue(options: {
  readonly store: FileSqliteSessionStore;
  readonly activeRuns: Map<string, RunHandle>;
  readonly executeRun: (
    session: SessionMeta,
    run: RunHandle,
    modelId: string,
  ) => Promise<void>;
}) {
  const turnStarts = new Map<string, Promise<void>>();
  const start: StartTurn = async (input) => {
    const existing = options.activeRuns.get(input.session.id);
    if (existing !== undefined) {
      existing.controller.abort("superseded");
    }
    const run = await emitAssistantTurnStart({
      store: options.store,
      ...input,
    });
    options.activeRuns.set(input.session.id, run);
    Promise.resolve(
      options.executeRun(input.session, run, input.modelId),
    ).catch((error: unknown) => {
      const kind = error instanceof Error ? error.name : "Unknown error";
      console.error("[iris] Assistant turn could not be finalized", kind);
    });
    return { streamId: run.streamId, messageId: run.messageId };
  };

  // Hold the session through the active-run check, user event and turn start.
  // Otherwise a concurrent send can start during one of the file writes.
  return async function withTurnStart<T>(
    sessionId: string,
    action: (start: StartTurn) => Promise<T>,
  ): Promise<T> {
    const previous = turnStarts.get(sessionId);
    const gate = Promise.withResolvers<undefined>();
    turnStarts.set(sessionId, gate.promise);
    try {
      await previous;
      return await action(start);
    } finally {
      gate.resolve(undefined);
      if (turnStarts.get(sessionId) === gate.promise) {
        turnStarts.delete(sessionId);
      }
    }
  };
}
