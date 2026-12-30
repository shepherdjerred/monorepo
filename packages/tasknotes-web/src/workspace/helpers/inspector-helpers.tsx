import type { Task } from "@shepherdjerred/facet-protocol";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import type { TaskDraft } from "#workspace/task-draft.ts";
import {
  moveTaskTrees,
  type CommandHandler,
} from "#workspace/workspace-commands.ts";

export function remapDraftIds(
  draft: TaskDraft,
  mapping: Readonly<Record<string, string>>,
): TaskDraft {
  const mapId = (id: string) =>
    Object.hasOwn(mapping, id) ? (mapping[id] ?? id) : id;
  const projectId = mapId(draft.projectId);
  const sectionId = mapId(draft.sectionId);
  const labelIds = draft.labelIds.map(mapId);
  if (
    projectId === draft.projectId &&
    sectionId === draft.sectionId &&
    labelIds.every((id, index) => id === draft.labelIds[index])
  ) {
    return draft;
  }
  return { ...draft, projectId, sectionId, labelIds };
}

const recurrenceFrequency =
  /(?:^|[;\n])(?:RRULE:)?FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:$|[;\n])/i;

export function draftError(
  draft: TaskDraft,
  baseline: TaskDraft,
): string | undefined {
  if (draft.title.trim() === "") return "Enter a task name before saving.";
  const recurrence = draft.recurrenceRule.trim();
  const scheduleChanged =
    draft.recurrenceRule !== baseline.recurrenceRule ||
    draft.dueDate !== baseline.dueDate;
  if (
    scheduleChanged &&
    recurrence !== "" &&
    !recurrenceFrequency.test(recurrence)
  )
    return "Use a daily, weekly, monthly, or yearly recurrence rule.";
  return scheduleChanged && recurrence !== "" && draft.dueDate === ""
    ? "Set a scheduled date for a repeating task."
    : undefined;
}

export function metadataChanged(
  draft: TaskDraft,
  baseline: TaskDraft,
): boolean {
  return (
    draft.priority !== baseline.priority ||
    draft.dueDate !== baseline.dueDate ||
    draft.dueTime !== baseline.dueTime ||
    draft.deadline !== baseline.deadline ||
    draft.recurrenceRule !== baseline.recurrenceRule ||
    draft.recurrenceBasis !== baseline.recurrenceBasis ||
    draft.projectId !== baseline.projectId ||
    draft.sectionId !== baseline.sectionId ||
    draft.labelIds.length !== baseline.labelIds.length ||
    draft.labelIds.some((id) => !baseline.labelIds.includes(id))
  );
}

export function draftMovement(
  options: { task: Task; data?: WorkspaceData; onCommand?: CommandHandler },
  draft: TaskDraft,
  baseline: TaskDraft,
) {
  if (
    options.data === undefined ||
    options.onCommand === undefined ||
    (draft.projectId === baseline.projectId &&
      draft.sectionId === baseline.sectionId)
  )
    return;
  const tasks = moveTaskTrees(
    options.data.tasks,
    [options.task.id],
    draft.projectId,
    draft.sectionId,
  );
  return {
    run: async () =>
      options.onCommand?.(
        { type: "TaskMove", args: { tasks } },
        { notice: "Moved task" },
      ),
  };
}

function MarkdownPreview({ description }: { description: string }) {
  const query = useQuery({
    queryKey: ["tasknotes", "markdown-preview-module"],
    queryFn: () => import("#workspace/markdown-preview.tsx"),
    // The service worker can serve this chunk while the device is offline.
    networkMode: "always",
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
  return (
    <LoadingBlock
      values={{ module: Loaded.fromQuery(query) }}
      delayMs={0}
      minDurationMs={0}
      fallback={
        <p className="feature-note" role="status">
          Loading preview…
        </p>
      }
      renderError={() => (
        <p role="alert">
          Could not load the preview. Save your changes and reload the page to
          try again.
        </p>
      )}
    >
      {({ module }) => <module.TaskMarkdownPreview description={description} />}
    </LoadingBlock>
  );
}

export function TaskDescription({
  description,
  canWrite,
  onChange,
  onBlur,
}: {
  description: string;
  canWrite: boolean;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(description === "");
  return (
    <section className="detail-desc-section" aria-label="Task notes">
      <div className="detail-section-header">
        <h2>Description</h2>
        {canWrite ? (
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setEditing(!editing);
            }}
          >
            {editing ? "Preview" : "Edit Markdown"}
          </button>
        ) : null}
      </div>
      {editing && canWrite ? (
        <>
          <label htmlFor={id} className="visually-hidden">
            Description
          </label>
          <textarea
            id={id}
            rows={4}
            placeholder="Add notes, links, or Markdown…"
            value={description}
            onBlur={onBlur}
            onChange={(event) => {
              onChange(event.target.value);
            }}
          />
        </>
      ) : canWrite && description.trim() === "" ? (
        <button
          type="button"
          className="feature-markdown"
          style={{
            display: "block",
            inlineSize: "100%",
            padding: 0,
            border: 0,
            background: "transparent",
            textAlign: "left",
            font: "inherit",
            color: "inherit",
            cursor: "pointer",
          }}
          onClick={() => {
            setEditing(true);
          }}
        >
          <span className="feature-note">No description yet.</span>
        </button>
      ) : (
        <div className="feature-markdown">
          {description.trim() === "" ? (
            <p className="feature-note">No description yet.</p>
          ) : (
            <MarkdownPreview description={description} />
          )}
        </div>
      )}
    </section>
  );
}
