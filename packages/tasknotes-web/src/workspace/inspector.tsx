import type {
  Label,
  Project,
  Section,
  Task,
} from "@shepherdjerred/facet-protocol";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import { Icon } from "#ui/icons.tsx";
import type { CivilDay } from "./civil-day.ts";
import { OrganizationFields, ScheduleFields } from "./inspector-fields.tsx";
import {
  draftError,
  draftMovement,
  metadataChanged,
  remapDraftIds,
  TaskDescription,
} from "./helpers/inspector-helpers.tsx";
import { swatchColor } from "./palette/swatches.ts";
import { TaskDiscussion } from "./task-discussion.tsx";
import { taskDraft, type TaskDraft } from "./task-draft.ts";
import type { CommandHandler } from "./workspace-commands.ts";
import "./workspace-features.css";

type InspectorProps = {
  task: Task;
  projects: Project[];
  labels: Label[];
  data?: WorkspaceData;
  timeZone: string;
  today: CivilDay;
  initialDraft?: TaskDraft;
  canWrite?: boolean;
  onSave:
    | ((draft: TaskDraft, original?: TaskDraft) => Promise<boolean> | boolean)
    | ((draft: TaskDraft) => void);
  onClose: () => void;
  onToggle: () => void;
  onAskDelete: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onDraftChange?: (draft: TaskDraft | null) => void;
  onCommand?: CommandHandler;
  onDownloadAttachment?: (
    taskId: string,
    commentId: string,
    filename: string,
  ) => Promise<void>;
  onOpenTask?: (task: Task) => void;
  prevTask?: Task | null;
  nextTask?: Task | null;
  tempIdMapping?: Readonly<Record<string, string>>;
};

function DetailHeader(props: {
  project: Project | undefined;
  section: Section | undefined;
  pending: boolean;
  justSaved: boolean;
  prevTask: Task | null | undefined;
  nextTask: Task | null | undefined;
  onOpenTask: ((task: Task) => void) | undefined;
  onClose: () => void;
}) {
  const showArrows =
    props.onOpenTask !== undefined &&
    (props.prevTask !== undefined || props.nextTask !== undefined);
  return (
    <header className="detail-modal-header">
      <div className="detail-breadcrumb">
        <span
          className="task-project-hash"
          style={{
            color:
              props.project === undefined
                ? undefined
                : swatchColor(props.project.color),
          }}
          aria-hidden="true"
        >
          <Icon
            name={
              props.project === undefined || props.project.is_inbox
                ? "tray"
                : "hash"
            }
          />
        </span>
        <span className="detail-breadcrumb-project">
          {props.project?.name ?? "Inbox"}
        </span>
        {props.section === undefined ? null : (
          <>
            <Icon name="chevron-right" />
            <span className="detail-breadcrumb-section">
              {props.section.name}
            </span>
          </>
        )}
      </div>

      <div className="detail-header-controls">
        {props.pending ? (
          <span className="detail-save-state" role="status">
            Saving…
          </span>
        ) : props.justSaved ? (
          <span className="detail-save-state is-saved" role="status">
            Saved
          </span>
        ) : null}

        {showArrows ? (
          <div className="detail-nav-arrows">
            <button
              type="button"
              className="icon-button detail-nav-btn"
              aria-label="Previous task"
              disabled={props.prevTask === null || props.prevTask === undefined}
              onClick={() => {
                if (props.prevTask !== null && props.prevTask !== undefined) {
                  props.onOpenTask?.(props.prevTask);
                }
              }}
            >
              <Icon name="chevron-up" />
            </button>
            <button
              type="button"
              className="icon-button detail-nav-btn"
              aria-label="Next task"
              disabled={props.nextTask === null || props.nextTask === undefined}
              onClick={() => {
                if (props.nextTask !== null && props.nextTask !== undefined) {
                  props.onOpenTask?.(props.nextTask);
                }
              }}
            >
              <Icon name="chevron-down" />
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className="icon-button detail-close-btn"
          aria-label="Close"
          disabled={props.pending}
          onClick={props.onClose}
        >
          <Icon name="close" />
        </button>
      </div>
    </header>
  );
}

function useTaskDraftSync(
  task: Task,
  timeZone: string,
  initialDraft: TaskDraft | undefined,
  tempIdMapping: Readonly<Record<string, string>> | undefined,
) {
  const [baseline, setBaseline] = useState(() => taskDraft(task, timeZone));
  const [draft, setDraft] = useState(() => initialDraft ?? baseline);
  const [received, setReceived] = useState(() => JSON.stringify(baseline));
  const [appliedMapping, setAppliedMapping] = useState(tempIdMapping);

  let currentBaseline = baseline;
  let currentDraft = draft;
  if (tempIdMapping !== appliedMapping) {
    setAppliedMapping(tempIdMapping);
    if (tempIdMapping !== undefined && Object.keys(tempIdMapping).length > 0) {
      currentBaseline = remapDraftIds(baseline, tempIdMapping);
      currentDraft = remapDraftIds(draft, tempIdMapping);
      if (currentBaseline !== baseline) setBaseline(currentBaseline);
      if (currentDraft !== draft) setDraft(currentDraft);
    }
  }

  const dirty =
    JSON.stringify(currentDraft) !== JSON.stringify(currentBaseline);

  const next = taskDraft(task, timeZone);
  const serialized = JSON.stringify(next);
  if (received !== serialized) {
    setReceived(serialized);
    if (!dirty) {
      setBaseline(next);
      setDraft(next);
    }
  }

  return {
    baseline: currentBaseline,
    setBaseline,
    draft: currentDraft,
    setDraft,
    dirty,
  };
}

export function InspectorForm(props: InspectorProps) {
  const { baseline, setBaseline, draft, setDraft, dirty } = useTaskDraftSync(
    props.task,
    props.timeZone,
    props.initialDraft,
    props.tempIdMapping,
  );
  const [pending, setPending] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState("");
  const titleId = useId();
  const canWrite = props.canWrite !== false;
  const { onDraftChange, onDirtyChange } = props;
  const draftRef = useRef(draft);
  const baselineRef = useRef(baseline);
  const pendingRef = useRef(pending);
  useEffect(() => {
    draftRef.current = draft;
    baselineRef.current = baseline;
    pendingRef.current = pending;
  }, [baseline, draft, pending]);

  useEffect(() => {
    onDirtyChange?.(dirty);
    onDraftChange?.(dirty ? draft : null);
  }, [dirty, draft, onDraftChange, onDirtyChange]);

  const saveNow = useCallback(async (): Promise<boolean> => {
    const currentDraft = draftRef.current;
    const currentBaseline = baselineRef.current;
    if (
      !canWrite ||
      pendingRef.current ||
      JSON.stringify(currentDraft) === JSON.stringify(currentBaseline)
    ) {
      return true;
    }
    const message = draftError(currentDraft, currentBaseline);
    if (message !== undefined) {
      setError(message);
      return false;
    }
    setPending(true);
    setError("");
    try {
      const movement = draftMovement(props, currentDraft, currentBaseline);
      const saveDraft =
        movement === undefined
          ? currentDraft
          : {
              ...currentDraft,
              projectId: currentBaseline.projectId,
              sectionId: currentBaseline.sectionId,
            };
      if ((await props.onSave(saveDraft, currentBaseline)) === false) {
        return false;
      }
      setBaseline(saveDraft);
      if (movement !== undefined && (await movement.run()) !== true) {
        return false;
      }
      setBaseline(currentDraft);
      onDirtyChange?.(false);
      onDraftChange?.(null);
      setJustSaved(true);
      return true;
    } catch (error_) {
      setError(
        error_ instanceof Error ? error_.message : "Couldn’t save this task.",
      );
      return false;
    } finally {
      setPending(false);
    }
  }, [canWrite, onDirtyChange, onDraftChange, props, setBaseline]);

  useEffect(() => {
    if (!justSaved) return;
    const timer = globalThis.setTimeout(() => {
      setJustSaved(false);
    }, 1800);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [justSaved]);

  useEffect(() => {
    if (!dirty || !canWrite || pending) return;
    if (draftError(draft, baseline) !== undefined) return;
    const delay = metadataChanged(draft, baseline) ? 0 : 600;
    const timer = globalThis.setTimeout(() => {
      void saveNow();
    }, delay);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [baseline, canWrite, dirty, draft, pending, saveNow]);

  const currentProject = props.projects.find((p) => p.id === draft.projectId);
  const currentSection = props.data?.sections.find(
    (s) => s.id === draft.sectionId && !s.is_deleted,
  );

  async function handleClose(): Promise<void> {
    if (dirty && canWrite) {
      const validation = draftError(draft, baseline);
      if (validation !== undefined) {
        setError(validation);
        props.onClose();
        return;
      }
      await saveNow();
    }
    props.onClose();
  }

  return (
    <div className="detail-modal-shell">
      <DetailHeader
        project={currentProject}
        section={currentSection}
        pending={pending}
        justSaved={justSaved}
        prevTask={props.prevTask}
        nextTask={props.nextTask}
        onOpenTask={props.onOpenTask}
        onClose={() => {
          void handleClose();
        }}
      />

      <div className="detail-modal-columns">
        <div className="detail-main-pane">
          <div
            className="detail-title-row"
            data-priority={draft.priority}
            data-completed={props.task.completed ? "true" : "false"}
          >
            <label className="complete">
              <input
                type="checkbox"
                checked={props.task.completed}
                disabled={!canWrite}
                aria-label={
                  props.task.completed
                    ? `Reopen ${props.task.title}`
                    : `Complete ${props.task.title}`
                }
                onChange={props.onToggle}
              />
            </label>
            <div className="detail-title-field">
              <label htmlFor={titleId} className="visually-hidden">
                Task name
              </label>
              <input
                id={titleId}
                type="text"
                name="title"
                className="detail-title-input"
                value={draft.title}
                readOnly={!canWrite}
                required
                onBlur={() => {
                  void saveNow();
                }}
                onChange={(event) => {
                  setDraft((current) => ({
                    ...current,
                    title: event.target.value,
                  }));
                }}
              />
            </div>
          </div>

          {error === "" ? null : (
            <p className="alert" role="alert">
              {error}
            </p>
          )}

          <TaskDescription
            description={draft.description}
            canWrite={canWrite}
            onBlur={() => {
              void saveNow();
            }}
            onChange={(description) => {
              setDraft((current) => ({ ...current, description }));
            }}
          />

          {props.data === undefined ? null : (
            <TaskDiscussion
              task={props.task}
              data={props.data}
              canWrite={canWrite}
              {...(props.onCommand === undefined
                ? {}
                : { onCommand: props.onCommand })}
              {...(props.onOpenTask === undefined
                ? {}
                : { onOpenTask: props.onOpenTask })}
              {...(props.onDownloadAttachment === undefined
                ? {}
                : { onDownloadAttachment: props.onDownloadAttachment })}
            />
          )}
        </div>

        <aside className="detail-meta-rail" aria-label="Task metadata">
          <OrganizationFields
            props={props}
            draft={draft}
            setDraft={setDraft}
            disabled={!canWrite}
          />
          <ScheduleFields
            draft={draft}
            setDraft={setDraft}
            today={props.today}
            disabled={!canWrite}
          />
          {canWrite ? (
            <div className="detail-rail-footer">
              <button
                type="button"
                className="row-menu-item is-danger"
                onClick={props.onAskDelete}
              >
                <Icon name="trash" />
                <span>Delete task</span>
              </button>
            </div>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
