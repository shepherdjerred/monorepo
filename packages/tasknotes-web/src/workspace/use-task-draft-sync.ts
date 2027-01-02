import type { Task } from "@shepherdjerred/facet-protocol";
import { useCallback, useState } from "react";
import { remapDraftIds } from "./helpers/inspector-helpers.tsx";
import { taskDraft, type TaskDraft } from "./task-draft.ts";

type DraftSyncState = {
  readonly baseline: TaskDraft;
  readonly draft: TaskDraft;
  readonly serverKey: string;
};

function resolveDraftSync(
  state: DraftSyncState | null,
  serverDraft: TaskDraft,
  serverKey: string,
  tempIdMapping: Readonly<Record<string, string>> | undefined,
): { readonly baseline: TaskDraft; readonly draft: TaskDraft } {
  if (state === null) {
    return { baseline: serverDraft, draft: serverDraft };
  }
  const hasMapping =
    tempIdMapping !== undefined && Object.keys(tempIdMapping).length > 0;
  const baseline = hasMapping
    ? remapDraftIds(state.baseline, tempIdMapping)
    : state.baseline;
  const draft = hasMapping
    ? remapDraftIds(state.draft, tempIdMapping)
    : state.draft;
  const stateDirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  if (!stateDirty && state.serverKey !== serverKey) {
    return { baseline: serverDraft, draft: serverDraft };
  }
  return { baseline, draft };
}

export function useTaskDraftSync(
  task: Task,
  timeZone: string,
  initialDraft: TaskDraft | undefined,
  tempIdMapping: Readonly<Record<string, string>> | undefined,
) {
  const serverDraft = taskDraft(task, timeZone);
  const serverKey = JSON.stringify(serverDraft);
  const [state, setState] = useState<DraftSyncState | null>(() =>
    initialDraft === undefined
      ? null
      : { baseline: serverDraft, draft: initialDraft, serverKey },
  );

  const { baseline, draft } = resolveDraftSync(
    state,
    serverDraft,
    serverKey,
    tempIdMapping,
  );
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);

  const setBaseline = useCallback(
    (nextBaseline: TaskDraft) => {
      setState((previous) => {
        const current = resolveDraftSync(
          previous,
          serverDraft,
          serverKey,
          tempIdMapping,
        );
        return { baseline: nextBaseline, draft: current.draft, serverKey };
      });
    },
    [serverDraft, serverKey, tempIdMapping],
  );

  const setDraft = useCallback(
    (updater: TaskDraft | ((current: TaskDraft) => TaskDraft)) => {
      setState((previous) => {
        const current = resolveDraftSync(
          previous,
          serverDraft,
          serverKey,
          tempIdMapping,
        );
        const nextDraft =
          typeof updater === "function" ? updater(current.draft) : updater;
        return { baseline: current.baseline, draft: nextDraft, serverKey };
      });
    },
    [serverDraft, serverKey, tempIdMapping],
  );

  return {
    baseline,
    setBaseline,
    draft,
    setDraft,
    dirty,
  };
}
