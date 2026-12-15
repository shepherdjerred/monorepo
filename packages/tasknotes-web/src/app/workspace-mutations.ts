import type { SyncCommand, Task } from "@shepherdjerred/facet-protocol";
import { useCallback, useEffect, useState } from "react";
import { workspaceEngine } from "#sync/workspace-engine.ts";
import {
  cueForCommand,
  feedbackAudio,
  type FeedbackAudioPlayer,
} from "./feedback/feedback-audio.ts";
import { actionError, reportAction } from "./ui-action.ts";
import { inverseFor, type UndoAction } from "./feedback/undo.ts";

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
  sound?: boolean | undefined;
  audio?: FeedbackAudioPlayer | undefined;
}): Promise<boolean> {
  try {
    await input.engine.enqueue(input.command, input.options);
    input.onSuccess?.();
    if (input.sound === true) {
      const cue = cueForCommand(input.command);
      if (cue !== null) {
        void (input.audio ?? feedbackAudio).play(cue);
      }
    }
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
  audio: FeedbackAudioPlayer = feedbackAudio,
) {
  const [undo, setUndo] = useState<UndoAction | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);

  useEffect(() => {
    if (sound) void audio.preload();
  }, [audio, sound]);

  const dismissError = useCallback(() => {
    setMutationError(null);
  }, []);

  const dismissUndo = useCallback(() => {
    setUndo(null);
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
      sound,
      audio,
    });
    if (!accepted) return false;
    if (inverse !== null) setUndo(inverse);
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
        if (sound) void audio.play("reverse");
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
    dismissUndo,
    performUndo,
    mutationError,
    dismissError,
    reportError,
  };
}
