import type { Task } from "@shepherdjerred/facet-protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CivilDay } from "#workspace/civil-day.ts";
import { InspectorForm } from "#workspace/inspector.tsx";
import type { WorkspaceData } from "#sync/sync.ts";
import {
  readTaskDraft,
  taskDraftChanges,
  type TaskDraft,
} from "#workspace/task-draft.ts";
import { createDraftPersister } from "./draft-persister.ts";
import { reportAction } from "./ui-action.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import { DecisionDialog } from "./workspace-dialog.tsx";
import { workspaceEngine } from "#sync/workspace-engine.ts";
import { activeLabels, activeProjects } from "#workspace/workspace.ts";

type RecoveredDraft = { value: TaskDraft | undefined; warning: string | null };

export function TaskEditor(props: {
  task: Task;
  data: WorkspaceData;
  today: CivilDay;
  timeZone: string;
  onCommand: CommandHandler;
  canWrite: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
  onToggle: () => void;
  onOpenTask: (task: Task) => void;
  prevTask?: Task | null;
  nextTask?: Task | null;
  tempIdMapping?: Readonly<Record<string, string>>;
}) {
  const id = props.task.id;
  const [initialId] = useState(id);
  const taskIdRef = useRef(id);
  const [draft, setDraft] = useState<RecoveredDraft | null>(null);
  const [askDelete, setAskDelete] = useState(false);
  const [storageError, setStorageError] = useState(false);

  const [persister] = useState(() =>
    createDraftPersister({
      save: (draftId, value) => workspaceEngine.saveDraft(draftId, value),
      clear: (draftId) => workspaceEngine.clearDraft(draftId),
      onSaved: () => {
        setStorageError(false);
      },
      onError: () => {
        setStorageError(true);
      },
    }),
  );

  useEffect(() => {
    taskIdRef.current = id;
  }, [id]);

  useEffect(() => {
    const onBeforeUnload = () => {
      void persister.flush();
    };
    globalThis.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      globalThis.removeEventListener("beforeunload", onBeforeUnload);
      persister.dispose();
    };
  }, [persister]);

  const persistDraft = useCallback(
    (value: TaskDraft | null): void => {
      persister.schedule(taskIdRef.current, value);
    },
    [persister],
  );

  useEffect(() => {
    let active = true;
    void reportAction(
      async () => {
        const saved = readTaskDraft(await workspaceEngine.getDraft(initialId));
        if (saved !== undefined) persister.markStored();
        if (active) setDraft({ value: saved, warning: null });
      },
      () => {
        if (active)
          setDraft({
            value: undefined,
            warning: "Saved drafts could not be opened.",
          });
      },
    );
    return () => {
      active = false;
    };
  }, [initialId, persister]);

  if (draft === null)
    return (
      <p role="status" className="empty">
        Opening task…
      </p>
    );
  return (
    <>
      {draft.warning === null ? null : <p role="status">{draft.warning}</p>}
      {storageError ? (
        <p role="alert">This draft could not be saved on this device.</p>
      ) : null}
      <InspectorForm
        task={props.task}
        data={props.data}
        projects={activeProjects(props.data.projects)}
        labels={activeLabels(props.data.labels)}
        today={props.today}
        timeZone={props.timeZone}
        canWrite={props.canWrite}
        {...(props.tempIdMapping === undefined
          ? {}
          : { tempIdMapping: props.tempIdMapping })}
        {...(draft.value === undefined ? {} : { initialDraft: draft.value })}
        onDirtyChange={props.onDirtyChange}
        onDraftChange={persistDraft}
        onCommand={props.onCommand}
        onSave={async (values, original) => {
          await persister.flush();
          const changes = taskDraftChanges(
            props.task,
            values,
            props.timeZone,
            original,
          );
          return (
            Object.keys(changes).length === 1 ||
            props.onCommand({ type: "TaskUpdate", args: changes })
          );
        }}
        onClose={props.onClose}
        onToggle={props.onToggle}
        onOpenTask={props.onOpenTask}
        {...(props.prevTask === undefined ? {} : { prevTask: props.prevTask })}
        {...(props.nextTask === undefined ? {} : { nextTask: props.nextTask })}
        onAskDelete={() => {
          setAskDelete(true);
        }}
        onDownloadAttachment={async (taskId, commentId, filename) => {
          const file = await workspaceEngine.attachment(taskId, commentId);
          const url = URL.createObjectURL(file);
          const download = document.createElement("a");
          download.href = url;
          download.download = filename;
          download.click();
          globalThis.setTimeout(() => {
            URL.revokeObjectURL(url);
          }, 0);
        }}
      />
      {askDelete ? (
        <DecisionDialog
          title="Delete task?"
          detail={props.task.title}
          action="Delete task"
          onDismiss={() => {
            setAskDelete(false);
          }}
          onDecision={() => {
            setAskDelete(false);
            void reportAction(
              async () => {
                if (
                  !(await props.onCommand({ type: "TaskDelete", args: { id } }))
                )
                  return;
                persister.schedule(id, null);
                await workspaceEngine.clearDraft(id);
                props.onDirtyChange(false);
                props.onClose();
              },
              () => {
                setStorageError(true);
              },
            );
          }}
        />
      ) : null}
    </>
  );
}
