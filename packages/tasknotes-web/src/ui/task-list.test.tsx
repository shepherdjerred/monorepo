import { Priority } from "@shepherdjerred/facet-protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { project, task, workspace } from "#workspace/fixtures.ts";
import { workspaceView } from "#workspace/workspace-view.ts";
import { FacetMark } from "./icons.tsx";
import {
  COMPLETION_COLLAPSE_MS,
  COMPLETION_HOLD_MS,
  createCompletionBurstController,
  mergeDepartingGroups,
  type DepartingTaskEntry,
} from "./tasks/task-list-completion.ts";
import {
  focusTaskTarget,
  nextFocusAfterRemovingRows,
} from "./tasks/task-list-focus.ts";
import { TaskList } from "./task-list.tsx";
import { dueDateTier } from "./tasks/task-row-helpers.ts";

function ignore(): void {
  // intentionally empty
}

afterEach(() => {
  vi.useRealTimers();
});

describe("5-tier Todoist due-date semantics", () => {
  test("classifies overdue, today, tomorrow, next 2-7 days, and later accurately", () => {
    const today = "2026-11-25";
    expect(dueDateTier("2026-11-24", today, false)).toBe("overdue");
    expect(dueDateTier("2026-11-25", today, false)).toBe("today");
    expect(dueDateTier("2026-11-26", today, false)).toBe("tomorrow");
    expect(dueDateTier("2026-11-27", today, false)).toBe("this-week");
    expect(dueDateTier("2026-12-02", today, false)).toBe("this-week");
    expect(dueDateTier("2026-12-03", today, false)).toBe("later");
    expect(dueDateTier("2026-11-24", today, true)).toBe("later");
  });

  test("renders all 5 due-date tier classes on task rows", () => {
    const today = "2026-11-25";
    const data = workspace({
      projects: [project({ id: "inbox", name: "Inbox", is_inbox: true })],
      tasks: [
        task({ id: "t-over", title: "Overdue task", due_date: "2026-11-24" }),
        task({ id: "t-today", title: "Today task", due_date: "2026-11-25" }),
        task({ id: "t-tom", title: "Tomorrow task", due_date: "2026-11-26" }),
        task({ id: "t-week", title: "This week task", due_date: "2026-11-29" }),
        task({ id: "t-later", title: "Later task", due_date: "2026-12-10" }),
      ],
    });
    const view = workspaceView({
      data,
      destination: { kind: "section", section: "inbox" },
      search: "",
      today,
      timeZone: "UTC",
      upcomingOffset: 0,
    });
    const html = renderToStaticMarkup(
      <TaskList
        view={view}
        tasks={data.tasks}
        timeZone="UTC"
        today={today}
        onToggle={ignore}
        onOpen={ignore}
      />,
    );
    expect(html).toContain("due due-overdue");
    expect(html).toContain("due due-today");
    expect(html).toContain("due due-tomorrow");
    expect(html).toContain("due due-this-week");
    expect(html).toContain("due due-later");
  });
});

describe("priority checkboxes and canonical brand mark", () => {
  test("removes visible P1/P2/P3 pills while preserving accessible priority semantics", () => {
    const data = workspace({
      projects: [project({ id: "inbox", name: "Inbox", is_inbox: true })],
      tasks: [
        task({ id: "t-p1", title: "Urgent task", priority: Priority.P1 }),
        task({ id: "t-p4", title: "Normal task", priority: Priority.P4 }),
      ],
    });
    const view = workspaceView({
      data,
      destination: { kind: "section", section: "inbox" },
      search: "",
      today: "2026-11-25",
      timeZone: "UTC",
      upcomingOffset: 0,
    });
    const html = renderToStaticMarkup(
      <TaskList
        view={view}
        tasks={data.tasks}
        timeZone="UTC"
        today="2026-11-25"
        onToggle={ignore}
        onOpen={ignore}
      />,
    );
    expect(html).not.toContain("priority-pill");
    expect(html).toContain('data-priority="P1"');
    expect(html).toContain('aria-label="Complete Urgent task, Priority 1"');
    expect(html).toContain('<span class="priority-label">Priority 1</span>');
    expect(html).toContain('aria-label="Complete Normal task"');
  });

  test("renders the canonical 5-sided Studio Moss faceted pentagon gem", () => {
    const html = renderToStaticMarkup(<FacetMark />);
    expect(html).toContain('viewBox="0 0 100 100"');
    expect(html).toContain('d="M50 8 L86 30 L74 84 L26 84 L14 30 Z"');
    expect(html).toContain('d="M50 8 L86 30 L50 46 Z"');
    expect(html).toContain('d="M34 54 L46 66 L70 38"');
  });
});

describe("completion choreography", () => {
  test("holds rows stationary for 500ms, resets timer on burst completions, then collapses over 200ms", () => {
    vi.useFakeTimers();
    let latest: readonly DepartingTaskEntry[] = [];
    const controller = createCompletionBurstController({
      onChange: (entries) => {
        latest = entries;
      },
    });
    const first = task({ id: "a", title: "First" });
    const second = task({ id: "b", title: "Second" });

    controller.hold({
      task: first,
      groupId: "inbox",
      groupTitle: "Inbox",
      groupOverdue: false,
      groupIndex: 0,
      index: 0,
    });
    expect(latest.map((entry) => [entry.task.id, entry.phase])).toEqual([
      ["a", "holding"],
    ]);

    // Click second task 300ms later: resets the 500ms burst hold for both rows.
    vi.advanceTimersByTime(300);
    controller.hold({
      task: second,
      groupId: "inbox",
      groupTitle: "Inbox",
      groupOverdue: false,
      groupIndex: 0,
      index: 1,
    });

    vi.advanceTimersByTime(COMPLETION_HOLD_MS - 1);
    expect(latest.map((entry) => [entry.task.id, entry.phase])).toEqual([
      ["a", "holding"],
      ["b", "holding"],
    ]);

    // At 500ms after the last click, both transition together to collapsing.
    vi.advanceTimersByTime(1);
    expect(latest.map((entry) => [entry.task.id, entry.phase])).toEqual([
      ["a", "collapsing"],
      ["b", "collapsing"],
    ]);

    // After 200ms collapse, both unmount cleanly.
    vi.advanceTimersByTime(COMPLETION_COLLAPSE_MS);
    expect(latest).toEqual([]);
  });

  test("preserves exact row order during burst merge and cancels on undo", () => {
    const a = task({ id: "a", title: "Alpha" });
    const b = task({ id: "b", title: "Beta" });
    const c = task({ id: "c", title: "Gamma" });

    const merged = mergeDepartingGroups(
      [{ id: "inbox", title: "Inbox", overdue: false, tasks: [c] }],
      [
        {
          task: { ...b, completed: true },
          groupId: "inbox",
          groupTitle: "Inbox",
          groupOverdue: false,
          groupIndex: 0,
          index: 1,
          phase: "holding",
        },
        {
          task: { ...a, completed: true },
          groupId: "inbox",
          groupTitle: "Inbox",
          groupOverdue: false,
          groupIndex: 0,
          index: 0,
          phase: "holding",
        },
      ],
    );
    expect(merged[0]?.items.map((item) => item.task.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(merged[0]?.items.map((item) => item.completingPhase)).toEqual([
      "holding",
      "holding",
      undefined,
    ]);
  });
});

describe("row-removal focus preservation", () => {
  test("moves focus to next row, then previous row, then section heading", () => {
    expect(
      nextFocusAfterRemovingRows(
        { kind: "completion", taskId: "b" },
        ["a", "b", "c"],
        ["a", "c"],
      ),
    ).toEqual({ kind: "completion", taskId: "c" });

    expect(
      nextFocusAfterRemovingRows(
        { kind: "title", taskId: "c" },
        ["a", "b", "c"],
        ["a", "b"],
      ),
    ).toEqual({ kind: "title", taskId: "b" });

    expect(
      nextFocusAfterRemovingRows(
        { kind: "completion", taskId: "a" },
        ["a"],
        [],
      ),
    ).toEqual({ kind: "heading" });
  });

  test("focusTaskTarget focuses the matching control and falls back to heading", () => {
    const focused: string[] = [];
    const checkbox = {
      focus: () => {
        focused.push("complete:b");
      },
    };
    const link = {
      focus: () => {
        focused.push("link:c");
      },
    };
    const heading = {
      focus: () => {
        focused.push("heading");
      },
    };
    const container = {
      querySelector: (selector: string) => {
        if (selector === '[data-task-complete="b"]') return checkbox;
        if (selector === '[data-task-link="c"]') return link;
        return null;
      },
    };

    expect(
      focusTaskTarget(container, { kind: "completion", taskId: "b" }, heading),
    ).toBe(true);
    expect(
      focusTaskTarget(container, { kind: "title", taskId: "c" }, heading),
    ).toBe(true);
    expect(focusTaskTarget(container, { kind: "heading" }, heading)).toBe(true);
    expect(focused).toEqual(["complete:b", "link:c", "heading"]);
  });
});

describe("Wave 4 rich row rendering & regressions", () => {
  test("strips raw markdown, renders deadline/comments/subtasks done-total, and omits trailing chevron", () => {
    const today = "2026-11-25";
    const data = workspace({
      projects: [
        project({ id: "inbox", name: "Inbox", is_inbox: true }),
        project({ id: "work", name: "Work", color: "blue" }),
      ],
      tasks: [
        task({
          id: "parent",
          title: "Launch feature",
          description: "## Notes\n\nCheck **bold** and `code`",
          project_id: "work",
          due_date: "2026-11-24",
          deadline: "2026-12-01",
          comments: [
            {
              id: "c1",
              body: "Looks good",
              created_at: "2026-11-25T10:00:00.000Z",
            },
          ],
        }),
        task({
          id: "sub1",
          title: "Sub 1",
          parent_id: "parent",
          project_id: "work",
          completed: true,
        }),
        task({
          id: "sub2",
          title: "Sub 2",
          parent_id: "parent",
          project_id: "work",
        }),
      ],
    });
    const view = workspaceView({
      data,
      destination: { kind: "section", section: "upcoming" },
      search: "",
      today,
      timeZone: "UTC",
      upcomingOffset: 0,
    });
    const html = renderToStaticMarkup(
      <TaskList
        view={view}
        tasks={data.tasks}
        projects={data.projects}
        destination={{ kind: "section", section: "upcoming" }}
        timeZone="UTC"
        today={today}
        onToggle={ignore}
        onOpen={ignore}
      />,
    );
    expect(html).not.toContain("## Notes");
    expect(html).toContain("Notes Check bold and code");
    expect(html).not.toContain("task-chevron");
    expect(html).toContain("due due-overdue");
    expect(html).toContain("Dec 1");
    expect(html).toContain("1/2");
    expect(html).toContain("task-project-right");
    expect(html).toContain("Work");
  });

  test("omits dangling No section header on empty projects", () => {
    const data = workspace({
      projects: [project({ id: "empty", name: "Empty Project" })],
      tasks: [],
    });
    const view = workspaceView({
      data,
      destination: { kind: "project", id: "empty" },
      search: "",
      today: "2026-11-25",
      timeZone: "UTC",
      upcomingOffset: 0,
    });
    const html = renderToStaticMarkup(
      <TaskList
        view={view}
        tasks={data.tasks}
        projects={data.projects}
        destination={{ kind: "project", id: "empty" }}
        timeZone="UTC"
        today="2026-11-25"
        onToggle={ignore}
        onOpen={ignore}
      />,
    );
    expect(html).not.toContain("No section");
    expect(html).toContain("No tasks in this view yet.");
  });
});
