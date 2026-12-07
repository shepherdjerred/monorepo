import { Priority } from "@shepherdjerred/facet-protocol";
import { describe, expect, test } from "vitest";
import {
  datePickerPresets,
  monthGrid,
  parseNaturalDateInput,
} from "./helpers/date-picker-helpers.ts";
import { project, task, workspace } from "./fixtures.ts";
import {
  formatCompletedDayHeading,
  groupCompletedByDay,
  stripMarkdown,
} from "./helpers/text-preview.ts";
import { workspaceView } from "./workspace-view.ts";
import { activeProjects } from "./workspace.ts";

describe("Wave 4 workspace data & helpers", () => {
  test("activeProjects orders nested child projects immediately beneath their parent (DFS)", () => {
    const projects = [
      project({ id: "zeta", name: "Zeta", child_order: 2 }),
      project({
        id: "alpha-child-b",
        name: "Alpha Child B",
        parent_id: "alpha",
        child_order: 2,
      }),
      project({ id: "inbox", name: "Inbox", is_inbox: true, child_order: 5 }),
      project({
        id: "alpha-grandchild",
        name: "Alpha Grandchild",
        parent_id: "alpha-child-a",
        child_order: 1,
      }),
      project({ id: "alpha", name: "Alpha", child_order: 1 }),
      project({
        id: "alpha-child-a",
        name: "Alpha Child A",
        parent_id: "alpha",
        child_order: 1,
      }),
    ];
    expect(activeProjects(projects).map((p) => p.id)).toEqual([
      "inbox",
      "alpha",
      "alpha-child-a",
      "alpha-grandchild",
      "alpha-child-b",
      "zeta",
    ]);
  });

  test("stripMarkdown removes raw markdown syntax cleanly for previews", () => {
    expect(
      stripMarkdown(
        "## Sprint Goals\n\n- [x] Ship **Wave 4** with `oxlint` and [docs](https://example.com)\n> _important note_",
      ),
    ).toBe("Sprint Goals Ship Wave 4 with oxlint and docs important note");
    expect(stripMarkdown("   ")).toBe("");
  });

  test("parseNaturalDateInput and datePickerPresets resolve Todoist NL dates", () => {
    const today = "2026-12-07"; // Monday
    expect(parseNaturalDateInput("today", today)).toEqual({
      day: "2026-12-07",
    });
    expect(parseNaturalDateInput("tomorrow 9am", today)).toEqual({
      day: "2026-12-08",
      time: "09:00",
    });
    expect(parseNaturalDateInput("this weekend", today)).toEqual({
      day: "2026-12-12",
    });
    expect(parseNaturalDateInput("next week", today)).toEqual({
      day: "2026-12-14",
    });
    expect(parseNaturalDateInput("Dec 25 at 3:30pm", today)).toEqual({
      day: "2026-12-25",
      time: "15:30",
    });
    const presets = datePickerPresets(today);
    expect(presets.map((p) => p.label)).toEqual([
      "Today",
      "Tomorrow",
      "Later this week",
      "This weekend",
      "Next week",
    ]);
    expect(monthGrid(2026, 11)).toHaveLength(42);
  });

  test("groupCompletedByDay groups completed tasks by civil day newest first", () => {
    const today = "2026-12-07";
    const tasks = [
      task({
        id: "t1",
        title: "Today task",
        completed: true,
        completed_at: "2026-12-07T18:00:00.000Z",
      }),
      task({
        id: "t2",
        title: "Yesterday task",
        completed: true,
        completed_at: "2026-12-06T12:00:00.000Z",
      }),
      task({
        id: "t3",
        title: "Earlier task",
        completed: true,
        completed_at: "2026-12-01T12:00:00.000Z",
      }),
    ];
    const groups = groupCompletedByDay(tasks, today, "UTC");
    expect(groups.map((g) => g.day)).toEqual([
      "2026-12-07",
      "2026-12-06",
      "2026-12-01",
    ]);
    expect(formatCompletedDayHeading("2026-12-07", today)).toContain("Today");
    expect(formatCompletedDayHeading("2026-12-06", today)).toContain(
      "Yesterday",
    );
  });

  test("board section returns Global Priority Board columns and project showCompleted appends completed", () => {
    const data = workspace({
      projects: [project({ id: "work", name: "Work" })],
      tasks: [
        task({
          id: "p1",
          title: "Urgent",
          project_id: "work",
          priority: Priority.P1,
        }),
        task({
          id: "done",
          title: "Finished",
          project_id: "work",
          completed: true,
        }),
      ],
    });
    const board = workspaceView({
      data,
      destination: { kind: "section", section: "board" },
      search: "",
      today: "2026-12-07",
      timeZone: "UTC",
      upcomingOffset: 0,
    });
    expect(board.title).toBe("Priority Board");
    expect(board.groups).toHaveLength(4);
    expect(board.groups[0]?.tasks.map((t) => t.id)).toEqual(["p1"]);

    const withDone = workspaceView({
      data,
      destination: { kind: "project", id: "work" },
      search: "",
      today: "2026-12-07",
      timeZone: "UTC",
      upcomingOffset: 0,
      projectPreferences: {
        layout: "list",
        grouping: "section",
        sort: "manual",
        showCompleted: true,
      },
    });
    expect(withDone.groups.some((g) => g.title === "Completed")).toBe(true);
  });
});
