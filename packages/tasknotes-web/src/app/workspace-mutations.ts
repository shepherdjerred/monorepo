import type { SyncCommand, Task } from "@shepherdjerred/facet-protocol";
import completionSound from "@shepherdjerred/facet-protocol/presentation/audio/complete.wav?url";
import { useCallback, useState } from "react";
import { actionError, reportAction } from "./ui-action.ts";
import { inverseFor, type UndoAction } from "./undo.ts";
import { workspaceEngine } from "#sync/workspace-engine.ts";

export type MutationEngine = Pick<
  typeof workspaceEngine,
  "enqueue" | "enqueueBatch"
>;

export function formatMutationError(error: unknown): string {
  if (
    error instanceof Error &&
    (error.name === "QuotaExceededError" || /quota/iu.test(error.message))
  ) {
    return "Browser storage is full. Free up space or remove old local data, then try again.";
  }
  return actionError(error);
}

export async function executeWorkspaceCommand(input: {
  engine: MutationEngine;
  command: SyncCommand;
  options?: { tempId?: string } | undefined;
  onError: (message: string) => void;
  onSuccess?: () => void;
}): Promise<boolean> {
  try {
    await input.engine.enqueue(input.command, input.options);
    input.onSuccess?.();
    return true;
  } catch (error) {
    input.onError(formatMutationError(error));
    return false;
  }
}

export function useWorkspaceMutations(
  tasks: readonly Task[],
  sound: boolean,
  engine: MutationEngine = workspaceEngine,
) {
  const [undo, setUndo] = useState<UndoAction | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);

  const dismissError = useCallback(() => {
    setMutationError(null);
  }, []);

  const reportError = useCallback((message: string) => {
    setMutationError(message);
  }, []);

  async function onCommand(
    command: SyncCommand,
    options?: { tempId?: string },
  ): Promise<boolean> {
    const inverse = inverseFor(command, tasks);
    const accepted = await executeWorkspaceCommand({
      engine,
      command,
      options,
      onError: setMutationError,
      onSuccess: () => {
        setMutationError(null);
      },
    });
    if (!accepted) return false;
    if (inverse !== null) setUndo(inverse);
    if (sound && command.type === "TaskComplete") {
      void reportAction(() => new Audio(completionSound).play());
    }
    return true;
  }

  async function performUndo(): Promise<void> {
    if (undo === null) return;
    await reportAction(
      async () => {
        await engine.enqueueBatch(
          undo.commands.map((command) => ({ command })),
        );
        setMutationError(null);
        setUndo(null);
      },
      (message) => {
        setMutationError(message);
      },
    );
  }

  function toggle(task: Task): void {
    void onCommand(
      task.completed
        ? { type: "TaskUncomplete", args: { id: task.id } }
        : {
            type: "TaskComplete",
            args: { id: task.id, completed_at: new Date().toISOString() },
          },
    );
  }

  return {
    onCommand,
    toggle,
    undo,
    performUndo,
    mutationError,
    dismissError,
    reportError,
  };
}
