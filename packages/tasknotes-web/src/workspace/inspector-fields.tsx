import {
  Priority,
  RecurrenceBasis,
  type Label,
  type Project,
} from "@shepherdjerred/facet-protocol";
import { useState, type Dispatch, type SetStateAction } from "react";
import type { WorkspaceData } from "#sync/sync.ts";
import { DatePickerPanel } from "#ui/date-picker-popover.tsx";
import { Icon } from "#ui/icons.tsx";
import { Popover } from "#ui/popover.tsx";
import { formatMonthDay, type CivilDay } from "./civil-day.ts";
import { RepeatBuilder } from "./repeat-builder.tsx";
import { swatchColor } from "./palette/swatches.ts";
import { readPriority, type TaskDraft } from "./task-draft.ts";
import type { CommandHandler } from "./workspace-commands.ts";
import { sectionsIn } from "./workspace.ts";

type SetDraft = Dispatch<SetStateAction<TaskDraft>>;
type FieldsProps = {
  draft: TaskDraft;
  setDraft: SetDraft;
  today: CivilDay;
  disabled: boolean;
};

const basicRules = new Set([
  "FREQ=DAILY",
  "FREQ=WEEKLY",
  "FREQ=MONTHLY",
  "FREQ=YEARLY",
]);

function RecurrenceFields({
  draft,
  setDraft,
  today,
}: Pick<FieldsProps, "draft" | "setDraft" | "today">) {
  const [custom, setCustom] = useState(
    draft.recurrenceRule !== "" && !basicRules.has(draft.recurrenceRule),
  );
  return (
    <div className="rail-stack">
      <label className="rail-field">
        <span className="rail-label">Repeat</span>
        <select
          value={custom ? "custom" : draft.recurrenceRule}
          onChange={(event) => {
            const rule = event.target.value;
            setCustom(rule === "custom");
            if (rule !== "custom") {
              setDraft((current) => ({
                ...current,
                recurrenceRule: rule,
                dueDate:
                  rule !== "" && current.dueDate === ""
                    ? today
                    : current.dueDate,
              }));
            } else if (draft.recurrenceRule === "") {
              setDraft((current) => ({
                ...current,
                recurrenceRule: "FREQ=WEEKLY",
                dueDate: current.dueDate === "" ? today : current.dueDate,
              }));
            }
          }}
        >
          <option value="">Doesn’t repeat</option>
          <option value="FREQ=DAILY">Daily</option>
          <option value="FREQ=WEEKLY">Weekly</option>
          <option value="FREQ=MONTHLY">Monthly</option>
          <option value="FREQ=YEARLY">Yearly</option>
          <option value="custom">Custom rule</option>
        </select>
      </label>
      {draft.recurrenceRule === "" ? null : (
        <label className="rail-field">
          <span className="rail-label">Repeat from</span>
          <select
            value={draft.recurrenceBasis}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                recurrenceBasis:
                  event.target.value === RecurrenceBasis.Completion.toString()
                    ? RecurrenceBasis.Completion
                    : RecurrenceBasis.Scheduled,
              }));
            }}
          >
            <option value={RecurrenceBasis.Scheduled}>Scheduled date</option>
            <option value={RecurrenceBasis.Completion}>Completion date</option>
          </select>
        </label>
      )}
      {custom ? (
        <div className="rail-repeat-custom">
          <RepeatBuilder
            rule={draft.recurrenceRule}
            dueDate={draft.dueDate === "" ? today : draft.dueDate}
            onChange={(recurrenceRule) => {
              setDraft((current) => ({ ...current, recurrenceRule }));
            }}
          />
          <label className="rail-field">
            <span className="rail-label">Recurrence rule</span>
            <textarea
              rows={2}
              value={draft.recurrenceRule}
              onChange={(event) => {
                setDraft((current) => ({
                  ...current,
                  recurrenceRule: event.target.value,
                }));
              }}
              placeholder="FREQ=WEEKLY;BYDAY=MO,WE;COUNT=8"
            />
          </label>
        </div>
      ) : null}
    </div>
  );
}

export function ScheduleFields({
  draft,
  setDraft,
  today,
  disabled,
}: FieldsProps) {
  const [dueOpen, setDueOpen] = useState(false);
  const [deadlineOpen, setDeadlineOpen] = useState(false);

  return (
    <fieldset className="rail-section" disabled={disabled}>
      <legend className="visually-hidden">Schedule</legend>

      <div className="rail-field">
        <span className="rail-label">Date</span>
        <Popover
          open={dueOpen}
          onClose={() => {
            setDueOpen(false);
          }}
          align="end"
          label="Scheduled date"
          trigger={
            <button
              type="button"
              className={`rail-picker-btn${draft.dueDate === "" ? "" : " is-set"}`}
              disabled={disabled}
              onClick={() => {
                setDeadlineOpen(false);
                setDueOpen((open) => !open);
              }}
            >
              <Icon name="calendar" />
              <span>
                {draft.dueDate === ""
                  ? "No date"
                  : `${formatMonthDay(draft.dueDate)}${draft.dueTime === "" ? "" : ` · ${draft.dueTime}`}`}
              </span>
            </button>
          }
        >
          <DatePickerPanel
            today={today}
            value={draft.dueDate}
            time={draft.dueTime}
            recurrenceRule={draft.recurrenceRule}
            recurrenceBasis={draft.recurrenceBasis}
            showTime
            showRepeat
            onSelect={(result) => {
              setDraft((current) => ({
                ...current,
                dueDate: result.dueDate,
                dueTime:
                  result.dueDate === ""
                    ? ""
                    : (result.dueTime ?? current.dueTime),
                recurrenceRule:
                  result.dueDate === ""
                    ? ""
                    : (result.recurrenceRule ?? current.recurrenceRule),
                recurrenceBasis:
                  result.recurrenceBasis ?? current.recurrenceBasis,
              }));
            }}
            onClose={() => {
              setDueOpen(false);
            }}
          />
        </Popover>
      </div>

      <div className="rail-field">
        <span className="rail-label">Deadline</span>
        <Popover
          open={deadlineOpen}
          onClose={() => {
            setDeadlineOpen(false);
          }}
          align="end"
          label="Deadline"
          trigger={
            <button
              type="button"
              className={`rail-picker-btn${draft.deadline === "" ? "" : " is-set"}`}
              disabled={disabled}
              onClick={() => {
                setDueOpen(false);
                setDeadlineOpen((open) => !open);
              }}
            >
              <Icon name="flag" />
              <span>
                {draft.deadline === ""
                  ? "No deadline"
                  : formatMonthDay(draft.deadline)}
              </span>
            </button>
          }
        >
          <DatePickerPanel
            today={today}
            value={draft.deadline}
            onSelect={(result) => {
              setDraft((current) => ({
                ...current,
                deadline: result.dueDate,
              }));
            }}
            onClose={() => {
              setDeadlineOpen(false);
            }}
          />
        </Popover>
      </div>

      <RecurrenceFields draft={draft} setDraft={setDraft} today={today} />
    </fieldset>
  );
}

function NewLabel({
  labels,
  onCommand,
  onAttach,
}: {
  labels: Label[];
  onCommand: CommandHandler;
  onAttach: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);

  async function attach() {
    const title = name.trim();
    if (pending || title === "") return;
    setPending(true);
    try {
      const found = labels.find(
        (label) => label.name.toLowerCase() === title.toLowerCase(),
      );
      const id = found?.id ?? `tmp-${crypto.randomUUID()}`;
      if (
        found !== undefined ||
        (await onCommand(
          { type: "LabelAdd", args: { name: title } },
          { tempId: id },
        ))
      ) {
        onAttach(id);
        setName("");
        setOpen(false);
      }
    } finally {
      setPending(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="rail-add-label"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon name="plus" />
        <span>Add label</span>
      </button>
    );
  }

  return (
    <div className="rail-new-label">
      <input
        value={name}
        aria-label="New label name"
        placeholder="Label name…"
        autoFocus
        onChange={(event) => {
          setName(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            void attach();
          } else if (event.key === "Escape") {
            setOpen(false);
            setName("");
          }
        }}
      />
      <button
        type="button"
        className="secondary capture-btn-sm"
        disabled={pending || name.trim() === ""}
        onClick={() => void attach()}
      >
        Add
      </button>
    </div>
  );
}

export function OrganizationFields({
  props,
  draft,
  setDraft,
  disabled,
}: {
  props: {
    projects: Project[];
    labels: Label[];
    data?: WorkspaceData;
    onCommand?: CommandHandler;
  };
  draft: TaskDraft;
  setDraft: SetDraft;
  disabled: boolean;
}) {
  const sections =
    props.data === undefined ? [] : sectionsIn(props.data, draft.projectId);
  return (
    <fieldset className="rail-section" disabled={disabled}>
      <legend className="visually-hidden">Organize</legend>
      <label className="rail-field">
        <span className="rail-label">Project</span>
        <select
          name="project"
          value={draft.projectId}
          onChange={(event) => {
            setDraft((current) => ({
              ...current,
              projectId: event.target.value,
              sectionId: "",
            }));
          }}
        >
          {draft.projectId === "" ||
          !props.projects.some((project) => project.is_inbox) ? (
            <option value="">Inbox</option>
          ) : null}
          {props.projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>

      {sections.length > 0 || draft.sectionId !== "" ? (
        <label className="rail-field">
          <span className="rail-label">Section</span>
          <select
            name="section"
            value={draft.sectionId}
            onChange={(event) => {
              setDraft((current) => ({
                ...current,
                sectionId: event.target.value,
              }));
            }}
          >
            <option value="">No section</option>
            {sections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <label className="rail-field">
        <span className="rail-label">Priority</span>
        <select
          name="priority"
          value={draft.priority}
          onChange={(event) => {
            const priority = readPriority(event.target.value);
            if (priority !== undefined) {
              setDraft((current) => ({ ...current, priority }));
            }
          }}
        >
          <option value={Priority.P1}>Priority 1</option>
          <option value={Priority.P2}>Priority 2</option>
          <option value={Priority.P3}>Priority 3</option>
          <option value={Priority.P4}>No priority</option>
        </select>
      </label>

      <div className="rail-field">
        <span className="rail-label">Labels</span>
        <div className="rail-labels" aria-label="Labels">
          {props.labels.map((label) => {
            const active = draft.labelIds.includes(label.id);
            const color = swatchColor(label.color);
            return (
              <label
                className={`rail-label-pill${active ? " is-active" : ""}`}
                key={label.id}
              >
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setDraft((current) => ({
                      ...current,
                      labelIds: checked
                        ? [...current.labelIds, label.id]
                        : current.labelIds.filter((id) => id !== label.id),
                    }));
                  }}
                />
                <span
                  className="swatch"
                  style={
                    color === undefined ? undefined : { backgroundColor: color }
                  }
                />
                <span>{label.name}</span>
              </label>
            );
          })}
        </div>
        {disabled || props.onCommand === undefined ? null : (
          <NewLabel
            labels={props.labels}
            onCommand={props.onCommand}
            onAttach={(id) => {
              setDraft((current) =>
                current.labelIds.includes(id)
                  ? current
                  : { ...current, labelIds: [...current.labelIds, id] },
              );
            }}
          />
        )}
      </div>
    </fieldset>
  );
}
