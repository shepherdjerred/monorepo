import { Priority, type TaskAddArgs } from "@shepherdjerred/facet-protocol";
import { useRef, useState } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import {
  parseCapture,
  repositionLiteralSpans,
  type LiteralSpan,
} from "#workspace/capture-parser.ts";
import type { CivilDay } from "#workspace/civil-day.ts";
import { isoForWallTime } from "#workspace/task-schedule.ts";
import type { CommandHandler } from "#workspace/workspace-commands.ts";
import {
  activeLabels,
  activeProjects,
  type Destination,
} from "#workspace/workspace.ts";
import { CaptureChipBar } from "#ui/capture-chips.tsx";
import { Icon } from "#ui/icons.tsx";

function applyDateOverride(
  args: TaskAddArgs,
  dateOverride: string | undefined,
  timeOverride: string | undefined,
  timeZone: string,
): void {
  if (dateOverride === undefined) return;
  if (dateOverride === "") {
    delete args.due_date;
    delete args.due_datetime;
    delete args.due_timezone;
    return;
  }
  args.due_date = dateOverride;
  args.due_timezone = timeZone;
  if (timeOverride !== undefined && timeOverride !== "") {
    args.due_datetime = isoForWallTime(dateOverride, timeOverride, timeZone);
  } else {
    delete args.due_datetime;
  }
}

export function InlineAddTask(props: {
  data: WorkspaceData;
  destination: Destination;
  today: CivilDay;
  timeZone: string;
  sectionId?: string | undefined;
  civilDate?: CivilDay | undefined;
  priority?: Priority | undefined;
  onCommand: CommandHandler;
  label?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [description, setDescription] = useState("");
  const [literalSpans, setLiteralSpans] = useState<LiteralSpan[]>([]);
  const [projectOverride, setProjectOverride] = useState<string>();
  const [priorityOverride, setPriorityOverride] = useState<
    Priority | undefined
  >(props.priority);
  const [dateOverride, setDateOverride] = useState<string>();
  const [timeOverride, setTimeOverride] = useState<string>();
  const [deadlineOverride, setDeadlineOverride] = useState<string>();
  const [labelOverrides, setLabelOverrides] = useState<string[]>([]);
  const [hasPopover, setHasPopover] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const projects = activeProjects(props.data.projects);
  const labels = activeLabels(props.data.labels);

  if (!open) {
    return (
      <button
        type="button"
        className="inline-add-ghost"
        data-inline-add-trigger="true"
        onClick={() => {
          setOpen(true);
          globalThis.setTimeout(() => {
            inputRef.current?.focus();
          }, 0);
        }}
      >
        <span className="inline-add-plus" aria-hidden="true">
          <Icon name="plus" />
        </span>
        <span>{props.label ?? "Add task"}</span>
      </button>
    );
  }

  const parsed = parseCapture(
    raw,
    {
      data: props.data,
      destination: props.destination,
      today: props.today,
      timeZone: props.timeZone,
      ...(props.civilDate === undefined
        ? {}
        : { upcomingDay: props.civilDate }),
      ...(props.sectionId === undefined ? {} : { sectionId: props.sectionId }),
    },
    literalSpans,
  );

  const effectiveProject = projectOverride ?? parsed.args.project_id;
  const effectivePriority =
    priorityOverride ?? parsed.args.priority ?? Priority.P4;
  const effectiveDate = dateOverride ?? parsed.args.due_date ?? "";
  const effectiveDeadline = deadlineOverride ?? parsed.args.deadline ?? "";
  const combinedLabelIds = [
    ...new Set([...(parsed.args.label_ids ?? []), ...labelOverrides]),
  ];

  function resetFields(): void {
    setRaw("");
    setDescription("");
    setLiteralSpans([]);
    setDateOverride(undefined);
    setTimeOverride(undefined);
    setDeadlineOverride(undefined);
    setLabelOverrides([]);
    setPriorityOverride(props.priority);
    setHasPopover(false);
  }

  async function submit(): Promise<void> {
    if (busy || parsed.args.title === "") return;
    setBusy(true);
    try {
      const args: TaskAddArgs = {
        ...parsed.args,
        project_id: effectiveProject,
        priority: effectivePriority,
      };
      if (description.trim() !== "") args.description = description.trim();
      applyDateOverride(args, dateOverride, timeOverride, props.timeZone);
      if (effectiveDeadline === "") delete args.deadline;
      else args.deadline = effectiveDeadline;

      const finalLabels = [...combinedLabelIds];
      for (const name of parsed.newLabels) {
        const tempId = `tmp-${crypto.randomUUID()}`;
        const created = await props.onCommand(
          { type: "LabelAdd", args: { name } },
          { tempId },
        );
        if (!created) return;
        finalLabels.push(tempId);
      }
      if (finalLabels.length > 0) args.label_ids = finalLabels;

      const ok = await props.onCommand(
        { type: "TaskAdd", args },
        { tempId: `tmp-${crypto.randomUUID()}`, notice: `Added ${args.title}` },
      );
      if (ok) {
        resetFields();
        inputRef.current?.focus();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="inline-capture-card"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        if (!hasPopover && event.key === "Escape") {
          event.stopPropagation();
          resetFields();
          setOpen(false);
        }
      }}
    >
      <input
        ref={inputRef}
        type="text"
        className="capture-title-input"
        placeholder="Task name (e.g. Ship v2 tomorrow p1 @work)"
        aria-label="Inline task name"
        autoComplete="off"
        value={raw}
        onChange={(event) => {
          const next = event.target.value;
          setRaw(next);
          setLiteralSpans((spans) => repositionLiteralSpans(raw, next, spans));
        }}
      />
      <input
        type="text"
        className="capture-desc-input"
        placeholder="Description"
        aria-label="Inline task description"
        value={description}
        onChange={(event) => {
          setDescription(event.target.value);
        }}
      />
      {parsed.spans.length > 0 ? (
        <div className="capture-nl-chips" aria-label="Recognized phrases">
          {parsed.spans.map((span) => (
            <button
              key={`${span.start.toString()}-${span.end.toString()}`}
              type="button"
              className="capture-nl-chip"
              onClick={() => {
                setLiteralSpans((values) => [...values, span]);
              }}
            >
              {span.text} ×
            </button>
          ))}
        </div>
      ) : null}

      <CaptureChipBar
        today={props.today}
        dueDate={effectiveDate}
        dueTime={timeOverride}
        priority={effectivePriority}
        deadline={effectiveDeadline}
        labels={labels}
        selectedLabelIds={combinedLabelIds}
        onSchedule={(result) => {
          setDateOverride(result.dueDate);
          setTimeOverride(result.dueTime ?? "");
        }}
        onPriority={setPriorityOverride}
        onDeadline={setDeadlineOverride}
        onToggleLabel={(labelId, checked) => {
          setLabelOverrides((current) =>
            checked
              ? [...new Set([...current, labelId])]
              : current.filter((id) => id !== labelId),
          );
        }}
        onPopoverOpenChange={setHasPopover}
      />

      <div className="capture-footer">
        <label className="capture-project-picker">
          <span className="visually-hidden">Project</span>
          <Icon name="hash" />
          <select
            value={effectiveProject}
            onChange={(event) => {
              setProjectOverride(event.target.value);
            }}
          >
            {projects.some((p) => p.is_inbox) ? null : (
              <option value="">Inbox</option>
            )}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div className="capture-footer-actions">
          <button
            type="button"
            className="secondary capture-btn-sm"
            onClick={() => {
              resetFields();
              setOpen(false);
            }}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary capture-btn-sm"
            disabled={busy || parsed.args.title === ""}
          >
            {busy ? "Adding…" : "Add task"}
          </button>
        </div>
      </div>
    </form>
  );
}
