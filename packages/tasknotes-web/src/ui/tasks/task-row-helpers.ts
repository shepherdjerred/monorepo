import {
  Priority,
  type Task,
  type TaskUpdateArgs,
} from "@shepherdjerred/facet-protocol";
import {
  addDays,
  compareCivilDays,
  formatMonthDay,
  type CivilDay,
} from "#workspace/civil-day.ts";
import { isoForWallTime } from "#workspace/task-schedule.ts";
import type { DatePickerResult } from "#ui/date-picker-popover.tsx";

export type DueDateTier =
  | "overdue"
  | "today"
  | "tomorrow"
  | "this-week"
  | "later";

export function dueDateTier(
  due: CivilDay,
  today: CivilDay,
  completed: boolean,
): DueDateTier {
  if (completed) return "later";
  if (compareCivilDays(due, today) < 0) return "overdue";
  if (due === today) return "today";
  if (due === addDays(today, 1)) return "tomorrow";
  if (compareCivilDays(due, addDays(today, 7)) <= 0) return "this-week";
  return "later";
}

export function dueLabel(due: CivilDay, today: CivilDay): string {
  if (due === today) return "Today";
  if (due === addDays(today, 1)) return "Tomorrow";
  return due === addDays(today, -1) ? "Yesterday" : formatMonthDay(due);
}

export function priorityName(priority: Priority): string | null {
  return priority === Priority.P4 ? null : `Priority ${priority.slice(1)}`;
}

export function buildScheduleUpdate(
  task: Task,
  result: DatePickerResult,
  timeZone: string,
): TaskUpdateArgs {
  const { dueDate, dueTime, recurrenceRule, recurrenceBasis } = result;
  const args: TaskUpdateArgs = {
    id: task.id,
    due_date: dueDate,
    due_datetime:
      dueDate === "" || dueTime === undefined || dueTime === ""
        ? ""
        : isoForWallTime(dueDate, dueTime, timeZone),
    due_timezone: dueDate === "" ? "" : timeZone,
    due_string: "",
  };
  if (recurrenceRule !== undefined) {
    args.recurrence_rule = dueDate === "" ? "" : recurrenceRule;
  }
  if (recurrenceBasis !== undefined && (recurrenceRule ?? "") !== "") {
    args.recurrence_basis = recurrenceBasis;
  }
  return args;
}

export const PRIORITY_OPTIONS: readonly {
  value: Priority;
  label: string;
  short: string;
}[] = [
  { value: Priority.P1, label: "Priority 1", short: "P1" },
  { value: Priority.P2, label: "Priority 2", short: "P2" },
  { value: Priority.P3, label: "Priority 3", short: "P3" },
  { value: Priority.P4, label: "No priority", short: "P4" },
];
