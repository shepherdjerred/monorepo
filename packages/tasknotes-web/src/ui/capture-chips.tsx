import {
  Priority,
  type Label,
  type RecurrenceBasis,
} from "@shepherdjerred/facet-protocol";
import { useState } from "react";
import { formatMonthDay, type CivilDay } from "#workspace/civil-day.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import {
  DatePickerPanel,
  type DatePickerResult,
} from "./date-picker-popover.tsx";
import { Icon } from "./icons.tsx";
import { Popover } from "./popover.tsx";
import { PRIORITY_OPTIONS } from "./tasks/task-row-helpers.ts";

export function CaptureChipBar(props: {
  today: CivilDay;
  dueDate: string;
  dueTime?: string | undefined;
  recurrenceRule?: string | undefined;
  recurrenceBasis?: RecurrenceBasis | undefined;
  showRepeat?: boolean | undefined;
  priority: Priority;
  deadline: string;
  labels: readonly Label[];
  selectedLabelIds: readonly string[];
  onSchedule: (result: DatePickerResult) => void;
  onPriority: (priority: Priority) => void;
  onDeadline: (day: CivilDay) => void;
  onToggleLabel: (labelId: string, checked: boolean) => void;
  onPopoverOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const [popover, setPopover] = useState<
    "date" | "priority" | "deadline" | "labels" | null
  >(null);

  function setNext(next: "date" | "priority" | "deadline" | "labels" | null) {
    setPopover(next);
    props.onPopoverOpenChange?.(next !== null);
  }

  return (
    <div className="capture-chip-bar">
      <Popover
        open={popover === "date"}
        onClose={() => {
          setNext(null);
        }}
        align="start"
        label="Schedule date"
        trigger={
          <button
            type="button"
            className={`capture-chip${props.dueDate === "" ? "" : " is-set"}`}
            onClick={() => {
              setNext(popover === "date" ? null : "date");
            }}
          >
            <Icon name="calendar" />
            <span>
              {props.dueDate === ""
                ? "Date"
                : `${formatMonthDay(props.dueDate)}${(props.recurrenceRule ?? "") === "" ? "" : " ↻"}`}
            </span>
          </button>
        }
      >
        <DatePickerPanel
          today={props.today}
          value={props.dueDate}
          time={props.dueTime}
          recurrenceRule={props.recurrenceRule}
          recurrenceBasis={props.recurrenceBasis}
          showTime
          showRepeat={props.showRepeat}
          onSelect={props.onSchedule}
          onClose={() => {
            setNext(null);
          }}
        />
      </Popover>

      <Popover
        open={popover === "priority"}
        onClose={() => {
          setNext(null);
        }}
        align="start"
        label="Priority"
        trigger={
          <button
            type="button"
            className={`capture-chip${props.priority === Priority.P4 ? "" : " is-set"}`}
            data-priority={props.priority}
            onClick={() => {
              setNext(popover === "priority" ? null : "priority");
            }}
          >
            <Icon name="flag" />
            <span>
              {props.priority === Priority.P4 ? "Priority" : props.priority}
            </span>
          </button>
        }
      >
        <div className="chip-menu">
          {PRIORITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`chip-menu-item${props.priority === option.value ? " is-active" : ""}`}
              data-priority={option.value}
              onClick={() => {
                props.onPriority(option.value);
                setNext(null);
              }}
            >
              <Icon name="flag" />
              <span>{option.label}</span>
            </button>
          ))}
        </div>
      </Popover>

      <Popover
        open={popover === "deadline"}
        onClose={() => {
          setNext(null);
        }}
        align="start"
        label="Deadline"
        trigger={
          <button
            type="button"
            className={`capture-chip${props.deadline === "" ? "" : " is-set"}`}
            onClick={() => {
              setNext(popover === "deadline" ? null : "deadline");
            }}
          >
            <Icon name="flag" />
            <span>
              {props.deadline === ""
                ? "Deadline"
                : formatMonthDay(props.deadline)}
            </span>
          </button>
        }
      >
        <DatePickerPanel
          today={props.today}
          value={props.deadline}
          onSelect={(result) => {
            props.onDeadline(result.dueDate);
          }}
          onClose={() => {
            setNext(null);
          }}
        />
      </Popover>

      {props.labels.length > 0 ? (
        <Popover
          open={popover === "labels"}
          onClose={() => {
            setNext(null);
          }}
          align="start"
          label="Labels"
          trigger={
            <button
              type="button"
              className={`capture-chip${props.selectedLabelIds.length > 0 ? " is-set" : ""}`}
              onClick={() => {
                setNext(popover === "labels" ? null : "labels");
              }}
            >
              <Icon name="tag" />
              <span>
                {props.selectedLabelIds.length === 0
                  ? "Labels"
                  : `${props.selectedLabelIds.length.toString()} labels`}
              </span>
            </button>
          }
        >
          <div className="chip-menu">
            {props.labels.map((label) => (
              <label key={label.id} className="chip-menu-check">
                <input
                  type="checkbox"
                  checked={props.selectedLabelIds.includes(label.id)}
                  onChange={(event) => {
                    props.onToggleLabel(label.id, event.target.checked);
                  }}
                />
                <span
                  className="swatch"
                  style={{ backgroundColor: swatchColor(label.color) }}
                />
                <span>{label.name}</span>
              </label>
            ))}
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
