import {
  Priority,
  type RecurrenceBasis,
  type TaskAddArgs,
} from "@shepherdjerred/facet-protocol";
import { useId, useRef, useState } from "react";
import { CaptureChipBar } from "#ui/capture-chips.tsx";
import { Icon } from "#ui/icons.tsx";
import {
  parseCapture,
  repositionLiteralSpans,
  type CaptureContext,
  type LiteralSpan,
} from "./capture-parser.ts";
import { isCivilDay } from "./civil-day.ts";
import { isoForWallTime } from "./task-schedule.ts";
import type { CommandHandler } from "./workspace-commands.ts";
import { activeLabels, activeProjects, sectionsIn } from "./workspace.ts";
import "./workspace-features.css";

function overrideSchedule(input: {
  args: TaskAddArgs;
  day: string;
  time: string | undefined;
  repeat: string | undefined;
  basis: RecurrenceBasis | undefined;
  timeZone: string;
}): string | undefined {
  const { args, day, time, repeat, basis, timeZone } = input;
  if (day === "") {
    if ((repeat ?? args.recurrence_rule ?? "") !== "") {
      return "Choose a date for a repeating task.";
    }
    delete args.due_date;
    delete args.due_datetime;
    delete args.due_timezone;
  } else {
    if (!isCivilDay(day)) return "Choose a valid date.";
    args.due_date = day;
    args.due_timezone = timeZone;
    if (time === undefined) {
      // keep parsed time
    } else if (time === "") {
      delete args.due_datetime;
    } else {
      args.due_datetime = isoForWallTime(day, time, timeZone);
    }
  }
  if (repeat === "") delete args.recurrence_rule;
  else if (repeat !== undefined) args.recurrence_rule = repeat;
  if (basis !== undefined && (args.recurrence_rule ?? "") !== "") {
    args.recurrence_basis = basis;
  }
  delete args.due_string;
  return undefined;
}

function finalizeTaskArgs(input: {
  args: TaskAddArgs;
  section: string;
  deadline: string;
  description: string;
}): void {
  const { args, section, deadline, description } = input;
  if (section === "") delete args.section_id;
  else args.section_id = section;
  if (deadline === "") delete args.deadline;
  else args.deadline = deadline;
  if (description.trim() !== "") args.description = description.trim();
}

async function createPendingLabels(
  names: readonly string[],
  existing: readonly string[],
  onCommand: CommandHandler,
): Promise<string[] | undefined> {
  const labelIds = [...existing];
  for (const name of names) {
    const tempId = `tmp-${crypto.randomUUID()}`;
    const ok = await onCommand(
      { type: "LabelAdd", args: { name } },
      { tempId },
    );
    if (!ok) return undefined;
    labelIds.push(tempId);
  }
  return labelIds;
}

function CaptureProjectFooter(props: {
  projects: ReturnType<typeof activeProjects>;
  sections: ReturnType<typeof sectionsIn>;
  effectiveProject: string;
  effectiveSection: string;
  keepOpen: boolean;
  busy: boolean;
  canSubmit: boolean;
  onProject: (value: string) => void;
  onSection: (value: string) => void;
  onKeepOpen: (value: boolean) => void;
  onClose: () => void;
}) {
  return (
    <div className="quick-add-footer">
      <div className="quick-add-selectors">
        <label className="capture-project-picker">
          <span className="visually-hidden">Project</span>
          <Icon name="hash" />
          <select
            value={props.effectiveProject}
            onChange={(event) => {
              props.onProject(event.target.value);
            }}
          >
            {props.projects.some((option) => option.is_inbox) ? null : (
              <option value="">Inbox</option>
            )}
            {props.projects.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
        {props.sections.length === 0 ? null : (
          <label className="capture-project-picker">
            <span className="visually-hidden">Section</span>
            <select
              value={props.effectiveSection}
              onChange={(event) => {
                props.onSection(event.target.value);
              }}
            >
              <option value="">No section</option>
              {props.sections.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="quick-add-cta">
        <label className="quick-add-keep">
          <input
            type="checkbox"
            checked={props.keepOpen}
            onChange={(event) => {
              props.onKeepOpen(event.target.checked);
            }}
          />
          <span>Keep adding</span>
        </label>
        <button
          type="button"
          className="secondary capture-btn-sm"
          onClick={props.onClose}
          disabled={props.busy}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="primary capture-btn-sm"
          disabled={props.busy || !props.canSubmit}
        >
          {props.busy ? "Adding…" : "Add task"}
        </button>
      </div>
    </div>
  );
}

export function WorkspaceCapture(
  props: CaptureContext & { onCommand: CommandHandler; onClose: () => void },
) {
  const [raw, setRaw] = useState("");
  const [literalSpans, setLiteralSpans] = useState<LiteralSpan[]>([]);
  const [description, setDescription] = useState("");
  const [project, setProject] = useState<string>();
  const [section, setSection] = useState<string>();
  const [priority, setPriority] = useState<Priority>();
  const [day, setDay] = useState<string>();
  const [time, setTime] = useState<string>();
  const [repeat, setRepeat] = useState<string>();
  const [basis, setBasis] = useState<RecurrenceBasis>();
  const [deadline, setDeadline] = useState<string>();
  const [labelOverrides, setLabelOverrides] = useState<string[]>([]);
  const [keepOpen, setKeepOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  const capture = parseCapture(raw, props, literalSpans);
  const projects = activeProjects(props.data.projects);
  const labels = activeLabels(props.data.labels);
  const effectiveProject = project ?? capture.args.project_id;
  const projectSections = sectionsIn(props.data, effectiveProject);
  const effectiveSection =
    section ??
    (effectiveProject === capture.args.project_id
      ? capture.args.section_id
      : "") ??
    "";
  const effectiveDay = day ?? capture.args.due_date ?? "";
  const effectiveDeadline = deadline ?? capture.args.deadline ?? "";
  const effectivePriority = priority ?? capture.args.priority ?? Priority.P4;
  const effectiveRepeat = repeat ?? capture.args.recurrence_rule ?? "";
  const effectiveLabelIds = [
    ...new Set([...(capture.args.label_ids ?? []), ...labelOverrides]),
  ];

  function resetAfterAdd(title: string): void {
    setRaw("");
    setLiteralSpans([]);
    setDescription("");
    setDay(undefined);
    setTime(undefined);
    setRepeat(undefined);
    setDeadline(undefined);
    setLabelOverrides([]);
    setPriority(undefined);
    setMessage(`Added ${title}`);
    field.current?.focus();
  }

  async function createTask() {
    if (busy || capture.args.title === "") return;
    setBusy(true);
    setMessage("");
    try {
      const args: TaskAddArgs = {
        ...capture.args,
        project_id: effectiveProject,
        priority: effectivePriority,
      };
      finalizeTaskArgs({
        args,
        section: effectiveSection,
        deadline: effectiveDeadline,
        description,
      });
      if (day !== undefined || time !== undefined || repeat !== undefined) {
        const validation = overrideSchedule({
          args,
          day: effectiveDay,
          time,
          repeat,
          basis,
          timeZone: props.timeZone,
        });
        if (validation !== undefined) {
          setMessage(validation);
          return;
        }
      }
      const labelIds = await createPendingLabels(
        capture.newLabels,
        effectiveLabelIds,
        props.onCommand,
      );
      if (labelIds === undefined) return;
      if (labelIds.length > 0) args.label_ids = labelIds;
      const accepted = await props.onCommand(
        { type: "TaskAdd", args },
        { tempId: `tmp-${crypto.randomUUID()}`, notice: `Added ${args.title}` },
      );
      if (!accepted) return;
      if (!keepOpen) {
        props.onClose();
        return;
      }
      resetAfterAdd(args.title);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Couldn’t add this task.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="quick-add-modal"
      aria-label="Quick Add"
      onSubmit={(event) => {
        event.preventDefault();
        void createTask();
      }}
    >
      <div className="quick-add-body">
        <label htmlFor={titleId} className="visually-hidden">
          Task name
        </label>
        <input
          id={titleId}
          ref={field}
          className="capture-title-input"
          value={raw}
          autoComplete="off"
          autoFocus
          placeholder="Task name — e.g. Ship report tomorrow 9am {Friday} p1 @work"
          required
          onChange={(event) => {
            const nextRaw = event.target.value;
            setRaw(nextRaw);
            setLiteralSpans((spans) =>
              repositionLiteralSpans(raw, nextRaw, spans),
            );
          }}
        />
        <label htmlFor={descriptionId} className="visually-hidden">
          Description
        </label>
        <textarea
          id={descriptionId}
          className="capture-desc-input"
          rows={2}
          placeholder="Description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
        />

        {capture.spans.length === 0 ? null : (
          <div className="capture-nl-chips" aria-label="Recognized phrases">
            {capture.spans.map((span) => (
              <button
                type="button"
                key={`${span.start.toString()}-${span.end.toString()}`}
                className="capture-nl-chip"
                aria-label={`Keep ${span.text} in task name`}
                onClick={() => {
                  setLiteralSpans((values) => [...values, span]);
                }}
              >
                {span.text} <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        )}

        {capture.unresolvedProject === undefined ? null : (
          <p className="feature-note">
            Couldn’t find #{capture.unresolvedProject}. Choose a project below.
          </p>
        )}

        <CaptureChipBar
          today={props.today}
          dueDate={effectiveDay}
          dueTime={time}
          recurrenceRule={effectiveRepeat}
          recurrenceBasis={basis ?? capture.args.recurrence_basis}
          showRepeat
          priority={effectivePriority}
          deadline={effectiveDeadline}
          labels={labels}
          selectedLabelIds={effectiveLabelIds}
          onSchedule={(result) => {
            setDay(result.dueDate);
            setTime(result.dueTime);
            setRepeat(result.recurrenceRule);
            setBasis(result.recurrenceBasis);
          }}
          onPriority={setPriority}
          onDeadline={setDeadline}
          onToggleLabel={(labelId, checked) => {
            setLabelOverrides((current) =>
              checked
                ? [...new Set([...current, labelId])]
                : current.filter((id) => id !== labelId),
            );
          }}
        />
      </div>

      <CaptureProjectFooter
        projects={projects}
        sections={projectSections}
        effectiveProject={effectiveProject}
        effectiveSection={effectiveSection}
        keepOpen={keepOpen}
        busy={busy}
        canSubmit={capture.args.title !== ""}
        onProject={(value) => {
          setProject(value);
          setSection("");
        }}
        onSection={setSection}
        onKeepOpen={setKeepOpen}
        onClose={props.onClose}
      />

      {message === "" ? null : (
        <p className="quick-add-status" role="status">
          {message}
        </p>
      )}
    </form>
  );
}
