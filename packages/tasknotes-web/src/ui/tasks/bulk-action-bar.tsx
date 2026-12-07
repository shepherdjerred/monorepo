import type { Project, Task } from "@shepherdjerred/facet-protocol";
import { useState } from "react";
import type { CivilDay } from "#workspace/civil-day.ts";
import { moveTaskSchedule } from "#workspace/task-schedule.ts";
import {
  moveTaskTrees,
  type CommandHandler,
} from "#workspace/workspace-commands.ts";
import { DatePickerPanel } from "#ui/date-picker-popover.tsx";
import { Icon } from "#ui/icons.tsx";
import { Popover } from "#ui/popover.tsx";
import { PRIORITY_OPTIONS } from "./task-row-helpers.ts";

export function BulkActionBar(props: {
  selectedTasks: readonly Task[];
  allTasks: readonly Task[];
  projects: readonly Project[];
  today: CivilDay;
  timeZone: string;
  onCommand: CommandHandler;
  onClear: () => void;
}) {
  const [openMenu, setOpenMenu] = useState<
    "schedule" | "move" | "priority" | "delete" | null
  >(null);
  const [busy, setBusy] = useState(false);

  if (props.selectedTasks.length === 0) return null;
  const count = props.selectedTasks.length;

  async function runSchedule(day: CivilDay): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      if (day === "") {
        for (const task of props.selectedTasks) {
          await props.onCommand({
            type: "TaskUpdate",
            args: {
              id: task.id,
              due_date: "",
              due_datetime: "",
              due_timezone: "",
              due_string: "",
            },
          });
        }
      } else {
        await props.onCommand(
          {
            type: "TaskReschedule",
            args: {
              tasks: props.selectedTasks.map((task) =>
                moveTaskSchedule(task, day, props.timeZone),
              ),
            },
          },
          { notice: `Rescheduled ${count.toString()} tasks` },
        );
      }
      setOpenMenu(null);
      props.onClear();
    } finally {
      setBusy(false);
    }
  }

  async function runMove(projectId: string): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const tasks = moveTaskTrees(
        props.allTasks,
        props.selectedTasks.map((task) => task.id),
        projectId,
        "",
      );
      await props.onCommand(
        { type: "TaskMove", args: { tasks } },
        { notice: `Moved ${count.toString()} tasks` },
      );
      setOpenMenu(null);
      props.onClear();
    } finally {
      setBusy(false);
    }
  }

  async function runComplete(): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const completedAt = new Date().toISOString();
      for (const task of props.selectedTasks) {
        if (!task.completed) {
          await props.onCommand({
            type: "TaskComplete",
            args: { id: task.id, completed_at: completedAt },
          });
        }
      }
      props.onClear();
    } finally {
      setBusy(false);
    }
  }

  async function runDelete(): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      for (const task of props.selectedTasks) {
        await props.onCommand({ type: "TaskDelete", args: { id: task.id } });
      }
      setOpenMenu(null);
      props.onClear();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="bulk-action-bar"
      role="toolbar"
      aria-label="Bulk task actions"
    >
      <span className="bulk-count">{count} selected</span>

      <Popover
        open={openMenu === "schedule"}
        onClose={() => {
          setOpenMenu(null);
        }}
        placement="top"
        align="start"
        label="Schedule selected tasks"
        trigger={
          <button
            type="button"
            className="bulk-btn"
            disabled={busy}
            onClick={() => {
              setOpenMenu((m) => (m === "schedule" ? null : "schedule"));
            }}
          >
            <Icon name="calendar" />
            <span>Schedule</span>
          </button>
        }
      >
        <DatePickerPanel
          today={props.today}
          value=""
          onSelect={(result) => {
            void runSchedule(result.dueDate);
          }}
          onClose={() => {
            setOpenMenu(null);
          }}
        />
      </Popover>

      <Popover
        open={openMenu === "move"}
        onClose={() => {
          setOpenMenu(null);
        }}
        placement="top"
        align="start"
        label="Move selected tasks"
        trigger={
          <button
            type="button"
            className="bulk-btn"
            disabled={busy}
            onClick={() => {
              setOpenMenu((m) => (m === "move" ? null : "move"));
            }}
          >
            <Icon name="hash" />
            <span>Move</span>
          </button>
        }
      >
        <div className="chip-menu">
          {props.projects.some((p) => p.is_inbox) ? null : (
            <button
              type="button"
              className="chip-menu-item"
              onClick={() => {
                void runMove("");
              }}
            >
              <Icon name="tray" />
              <span>Inbox</span>
            </button>
          )}
          {props.projects.map((project) => (
            <button
              key={project.id}
              type="button"
              className="chip-menu-item"
              onClick={() => {
                void runMove(project.id);
              }}
            >
              <Icon name={project.is_inbox ? "tray" : "hash"} />
              <span>{project.name}</span>
            </button>
          ))}
        </div>
      </Popover>

      <Popover
        open={openMenu === "priority"}
        onClose={() => {
          setOpenMenu(null);
        }}
        placement="top"
        align="start"
        label="Set priority for selected tasks"
        trigger={
          <button
            type="button"
            className="bulk-btn"
            disabled={busy}
            onClick={() => {
              setOpenMenu((m) => (m === "priority" ? null : "priority"));
            }}
          >
            <Icon name="flag" />
            <span>Priority</span>
          </button>
        }
      >
        <div className="chip-menu">
          {PRIORITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className="chip-menu-item"
              data-priority={option.value}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    for (const task of props.selectedTasks) {
                      await props.onCommand({
                        type: "TaskUpdate",
                        args: { id: task.id, priority: option.value },
                      });
                    }
                    setOpenMenu(null);
                    props.onClear();
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              <Icon name="flag" />
              <span>{option.label}</span>
            </button>
          ))}
        </div>
      </Popover>

      <button
        type="button"
        className="bulk-btn"
        disabled={busy}
        onClick={() => {
          void runComplete();
        }}
      >
        <Icon name="check" />
        <span>Complete</span>
      </button>

      <Popover
        open={openMenu === "delete"}
        onClose={() => {
          setOpenMenu(null);
        }}
        placement="top"
        align="end"
        label="Confirm bulk delete"
        trigger={
          <button
            type="button"
            className="bulk-btn bulk-btn-danger"
            disabled={busy}
            onClick={() => {
              setOpenMenu((m) => (m === "delete" ? null : "delete"));
            }}
          >
            <Icon name="trash" />
            <span>Delete</span>
          </button>
        }
      >
        <div className="bulk-delete-confirm">
          <p>Delete {count} selected tasks?</p>
          <div className="capture-footer-actions">
            <button
              type="button"
              className="secondary capture-btn-sm"
              onClick={() => {
                setOpenMenu(null);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="danger capture-btn-sm"
              disabled={busy}
              onClick={() => {
                void runDelete();
              }}
            >
              Delete
            </button>
          </div>
        </div>
      </Popover>

      <button
        type="button"
        className="bulk-close"
        aria-label="Clear selection"
        onClick={props.onClear}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
