import captureVectors from "@shepherdjerred/facet-protocol/conformance/capture.vectors.json" with { type: "json" };
import filterVectors from "@shepherdjerred/facet-protocol/conformance/filters.vectors.json" with { type: "json" };
import recurrenceVectors from "@shepherdjerred/facet-protocol/conformance/recurrence.vectors.json" with { type: "json" };
import viewVectors from "@shepherdjerred/facet-protocol/conformance/views.vectors.json" with { type: "json" };
import {
  Priority,
  RecurrenceBasis,
  type Filter,
  type Label,
  type Project,
  type Section,
  type Task,
} from "@shepherdjerred/facet-protocol";
import { computeNextOccurrence } from "@shepherdjerred/facet-protocol/recurrence";
import { describe, expect, test } from "vitest";
import { applyLocal } from "#sync/local-projection.ts";
import { taskCompleteCommand, type WorkspaceData } from "#sync/sync.ts";
import {
  parseCapture,
  type CaptureContext,
  type LiteralSpan,
} from "./capture-parser.ts";
import { effectiveCivilDay } from "./civil-day.ts";
import { label, project, section, task, workspace } from "./fixtures.ts";
import { parseSavedFilter, SavedFilterSyntaxError } from "./saved-filter.ts";
import { workspaceView } from "./workspace-view.ts";
import {
  globalPriorityBoardColumns,
  projectGroups,
  type TaskGroup,
} from "./workspace.ts";

type FixtureProject = {
  id: string;
  name: string;
  color?: string;
  parent_id?: string | null;
  child_order?: number;
  is_inbox?: boolean;
  is_favorite?: boolean;
  is_archived?: boolean;
  is_deleted?: boolean;
};

type FixtureSection = {
  id: string;
  project_id: string;
  name: string;
  section_order?: number;
  is_archived?: boolean;
  is_deleted?: boolean;
};

type FixtureLabel = {
  id: string;
  name: string;
  color?: string;
  item_order?: number;
  is_favorite?: boolean;
  is_deleted?: boolean;
};

type FixtureFilter = {
  id: string;
  name: string;
  query: string;
  color?: string;
  item_order?: number;
  is_favorite?: boolean;
  is_deleted?: boolean;
};

type FixtureTask = {
  id: string;
  project_id: string;
  section_id?: string | null;
  parent_id?: string | null;
  title: string;
  description?: string;
  priority: string;
  child_order?: number;
  due_date?: string | null;
  due_datetime?: string | null;
  due_timezone?: string | null;
  due_string?: string | null;
  deadline?: string | null;
  is_recurring?: boolean;
  recurrence_rule?: string | null;
  recurrence_basis?: string | null;
  label_ids?: string[];
  completed?: boolean;
  completed_at?: string | null;
  is_deleted?: boolean;
  created_at?: string;
  updated_at?: string;
};

type RecurrenceVector = (typeof recurrenceVectors.next_occurrence)[number];
type ViewRequest = (typeof viewVectors.views)[number]["request"];

function toPriority(value: string): Priority {
  switch (value) {
    case "P1":
      return Priority.P1;
    case "P2":
      return Priority.P2;
    case "P3":
      return Priority.P3;
    case "P4":
      return Priority.P4;
    default:
      throw new Error(`Unknown fixture priority: ${value}`);
  }
}

function toRecurrenceBasis(value: string): RecurrenceBasis {
  switch (value) {
    case "Scheduled":
      return RecurrenceBasis.Scheduled;
    case "Completion":
      return RecurrenceBasis.Completion;
    default:
      throw new Error(`Unknown fixture recurrence basis: ${value}`);
  }
}

function optionalField<K extends string, V>(
  key: K,
  value: V | null | undefined,
): Partial<Record<K, V>> {
  const result: Partial<Record<K, V>> = {};
  if (value !== undefined && value !== null) result[key] = value;
  return result;
}

function stringProp(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function numberProp(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  return typeof value === "number" ? value : undefined;
}

function toProject(input: FixtureProject): Project {
  return project({
    id: input.id,
    name: input.name,
    ...optionalField("color", input.color),
    ...optionalField("parent_id", input.parent_id),
    ...optionalField("child_order", input.child_order),
    ...optionalField("is_inbox", input.is_inbox),
    ...optionalField("is_favorite", input.is_favorite),
    ...optionalField("is_archived", input.is_archived),
    ...optionalField("is_deleted", input.is_deleted),
  });
}

function toSection(input: FixtureSection): Section {
  return section({
    id: input.id,
    project_id: input.project_id,
    name: input.name,
    ...optionalField("section_order", input.section_order),
    ...optionalField("is_archived", input.is_archived),
    ...optionalField("is_deleted", input.is_deleted),
  });
}

function toLabel(input: FixtureLabel): Label {
  return label({
    id: input.id,
    name: input.name,
    ...optionalField("color", input.color),
    ...optionalField("item_order", input.item_order),
    ...optionalField("is_favorite", input.is_favorite),
    ...optionalField("is_deleted", input.is_deleted),
  });
}

function toFilter(input: FixtureFilter): Filter {
  return {
    id: input.id,
    user_id: "user",
    name: input.name,
    query: input.query,
    color: input.color ?? "gray",
    item_order: input.item_order ?? 0,
    is_favorite: input.is_favorite ?? false,
    is_deleted: input.is_deleted ?? false,
  };
}

function toTask(input: FixtureTask): Task {
  return task({
    id: input.id,
    project_id: input.project_id,
    title: input.title,
    priority: toPriority(input.priority),
    ...optionalField("section_id", input.section_id),
    ...optionalField("parent_id", input.parent_id),
    ...optionalField("description", input.description),
    ...optionalField("child_order", input.child_order),
    ...optionalField("due_date", input.due_date),
    ...optionalField("due_datetime", input.due_datetime),
    ...optionalField("due_timezone", input.due_timezone),
    ...optionalField("due_string", input.due_string),
    ...optionalField("deadline", input.deadline),
    ...optionalField("is_recurring", input.is_recurring),
    ...optionalField("recurrence_rule", input.recurrence_rule),
    ...optionalField(
      "recurrence_basis",
      typeof input.recurrence_basis === "string"
        ? toRecurrenceBasis(input.recurrence_basis)
        : undefined,
    ),
    ...optionalField("label_ids", input.label_ids),
    ...optionalField("completed", input.completed),
    ...optionalField("completed_at", input.completed_at),
    ...optionalField("is_deleted", input.is_deleted),
    ...optionalField("created_at", input.created_at),
    ...optionalField("updated_at", input.updated_at),
  });
}

function buildWorkspace(fixtures: {
  projects: readonly FixtureProject[];
  sections: readonly FixtureSection[];
  labels: readonly FixtureLabel[];
  filters?: readonly FixtureFilter[];
  tasks?: readonly FixtureTask[];
}): WorkspaceData {
  return workspace({
    projects: fixtures.projects.map((item) => toProject(item)),
    sections: fixtures.sections.map((item) => toSection(item)),
    labels: fixtures.labels.map((item) => toLabel(item)),
    filters: (fixtures.filters ?? []).map((item) => toFilter(item)),
    tasks: (fixtures.tasks ?? []).map((item) => toTask(item)),
  });
}

describe("protocol conformance: capture.vectors.json", () => {
  const data = buildWorkspace(captureVectors.fixtures);
  const context: CaptureContext = {
    data,
    destination: { kind: "section", section: "inbox" },
    today: captureVectors.context.today,
    timeZone: captureVectors.context.timeZone,
  };

  test.each(captureVectors.vectors)("$id: $description", (vector) => {
    const literalSpans: LiteralSpan[] =
      "literal_spans" in vector && Array.isArray(vector.literal_spans)
        ? vector.literal_spans
        : [];
    const parsed = parseCapture(vector.input, context, literalSpans);
    expect({
      title: parsed.args.title,
      project_id: parsed.args.project_id,
      section_id: parsed.args.section_id ?? null,
      priority: parsed.args.priority ?? Priority.P4,
      due_date: parsed.args.due_date ?? null,
      due_datetime: parsed.args.due_datetime ?? null,
      due_timezone: parsed.args.due_timezone ?? null,
      due_string: parsed.args.due_string ?? null,
      deadline: parsed.args.deadline ?? null,
      recurrence_rule: parsed.args.recurrence_rule ?? null,
      recurrence_basis: parsed.args.recurrence_basis ?? null,
      label_ids: parsed.args.label_ids ?? [],
      new_labels: parsed.newLabels,
      unresolved_project: parsed.unresolvedProject ?? null,
    }).toEqual(vector.expected);
  });
});

describe("protocol conformance: filters.vectors.json", () => {
  const baseData = buildWorkspace(filterVectors.fixtures);

  test.each(filterVectors.vectors)("$id: $description", (vector) => {
    if (vector.expected.status === "error") {
      let caught: unknown;
      try {
        parseSavedFilter(vector.query);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SavedFilterSyntaxError);
      if (caught instanceof SavedFilterSyntaxError) {
        expect(caught.kind).toBe(vector.expected.error_kind);
      }
      return;
    }

    const parsed = parseSavedFilter(vector.query);
    expect(parsed.includesCompleted).toBe(vector.expected.includes_completed);

    const dataWithFilter: WorkspaceData = {
      ...baseData,
      filters: [
        toFilter({
          id: "flt-conformance",
          name: "Conformance",
          query: vector.query,
        }),
      ],
    };
    const view = workspaceView({
      data: dataWithFilter,
      destination: { kind: "filter", id: "flt-conformance" },
      search: "",
      today: filterVectors.context.today,
      timeZone: filterVectors.context.timeZone,
      upcomingOffset: 0,
    });
    expect(view.message).toBeUndefined();
    expect(view.groups).toHaveLength(1);
    expect(view.groups[0]?.tasks.map((item) => item.id)).toEqual(
      vector.expected.task_ids,
    );
  });
});

function parseRecurrenceInput(input: RecurrenceVector["input"]) {
  const record: Record<string, unknown> = input;
  const dueDate = stringProp(record, "due_date");
  const dueDatetime = stringProp(record, "due_datetime");
  const dueTimezone = stringProp(record, "due_timezone");
  const rawBasis = stringProp(record, "basis");
  const completedAtIso = stringProp(record, "completed_at");
  return {
    rule: input.rule,
    dueDate,
    dueDatetime,
    dueTimezone,
    basis: rawBasis === undefined ? undefined : toRecurrenceBasis(rawBasis),
    completedAtIso,
  };
}

function assertNextOccurrenceVector(vector: RecurrenceVector): void {
  const parsedInput = parseRecurrenceInput(vector.input);
  const direct = computeNextOccurrence({
    rule: parsedInput.rule,
    dueDate: parsedInput.dueDate,
    dueDatetime: parsedInput.dueDatetime,
    dueTimezone: parsedInput.dueTimezone,
    basis: parsedInput.basis,
    completedAt:
      parsedInput.completedAtIso === undefined
        ? undefined
        : new Date(parsedInput.completedAtIso),
  });

  if (vector.expected.ended) {
    expect(direct).toEqual({ ended: true });
  } else {
    expect(direct.ended).toBe(false);
    if (!direct.ended) {
      expect(direct.nextDate.toISOString()).toBe(vector.expected.next_date);
      expect(direct.updatedRule).toBe(vector.expected.updated_rule);
    }
  }

  const recurringTask = task({
    id: `task-${vector.id}`,
    title: vector.id,
    is_recurring: true,
    recurrence_rule: parsedInput.rule,
    ...optionalField("due_date", parsedInput.dueDate),
    ...optionalField("due_datetime", parsedInput.dueDatetime),
    ...optionalField("due_timezone", parsedInput.dueTimezone),
    ...optionalField("recurrence_basis", parsedInput.basis),
  });
  const completionTimestamp =
    parsedInput.completedAtIso ??
    parsedInput.dueDatetime ??
    (parsedInput.dueDate === undefined
      ? "2026-12-01T00:00:00.000Z"
      : `${parsedInput.dueDate}T00:00:00.000Z`);

  const projected = applyLocal(
    workspace({ tasks: [recurringTask] }),
    taskCompleteCommand(
      { id: recurringTask.id, completed_at: completionTimestamp },
      { uuid: `cmd-${vector.id}` },
    ),
    completionTimestamp,
  ).tasks[0];

  expect(projected).toBeDefined();
  if (vector.expected.ended) {
    expect(projected?.completed).toBe(true);
    return;
  }
  expect(projected?.completed).toBe(false);
  expect(projected?.recurrence_rule).toBe(vector.expected.updated_rule);
  const expectedDueDate = stringProp(vector.expected, "expected_due_date");
  if (expectedDueDate !== undefined) {
    expect(projected?.due_date).toBe(expectedDueDate);
  }
  if (parsedInput.dueDatetime !== undefined) {
    expect(projected?.due_datetime).toBe(vector.expected.next_date);
  }
}

describe("protocol conformance: recurrence.vectors.json", () => {
  describe("effective_civil_day", () => {
    test.each(recurrenceVectors.effective_civil_day)(
      "$id: $description",
      (vector) => {
        const result = effectiveCivilDay(
          {
            due_date: vector.input.due_date,
            due_datetime: vector.input.due_datetime,
          },
          vector.input.viewerTimeZone,
        );
        expect(result ?? null).toBe(vector.expected);
      },
    );
  });

  describe("next_occurrence", () => {
    test.each(recurrenceVectors.next_occurrence)(
      "$id: $description",
      (vector) => {
        assertNextOccurrenceVector(vector);
      },
    );
  });
});

function toGrouping(value: string | undefined): "section" | "priority" {
  return value === "priority" ? "priority" : "section";
}

function toSort(value: string | undefined): "manual" | "title" | "priority" {
  if (value === "title") return "title";
  if (value === "priority") return "priority";
  return "manual";
}

function evaluateBoardRequest(
  data: WorkspaceData,
  record: Record<string, unknown>,
): TaskGroup[] {
  if (stringProp(record, "board_scope") === "global_priority") {
    return globalPriorityBoardColumns(data);
  }
  return projectGroups(data, stringProp(record, "project_id") ?? "", "", {
    layout: "board",
    grouping: toGrouping(stringProp(record, "grouping")),
    sort: toSort(stringProp(record, "sort")),
  });
}

function evaluateViewRequest(
  data: WorkspaceData,
  request: ViewRequest,
): TaskGroup[] {
  const record: Record<string, unknown> = request;
  const base = {
    data,
    search: "",
    today: viewVectors.context.today,
    timeZone: viewVectors.context.timeZone,
    upcomingOffset: numberProp(record, "offset") ?? 0,
  };
  switch (request.view) {
    case "today":
    case "inbox":
    case "upcoming":
    case "completed":
      return workspaceView({
        ...base,
        destination: { kind: "section", section: request.view },
      }).groups;
    case "project":
      return workspaceView({
        ...base,
        destination: {
          kind: "project",
          id: stringProp(record, "project_id") ?? "",
        },
        projectPreferences: {
          layout: "list",
          grouping: toGrouping(stringProp(record, "grouping")),
          sort: toSort(stringProp(record, "sort")),
        },
      }).groups;
    case "label":
      return workspaceView({
        ...base,
        destination: {
          kind: "label",
          id: stringProp(record, "label_id") ?? "",
        },
      }).groups;
    case "filter":
      return workspaceView({
        ...base,
        destination: {
          kind: "filter",
          id: stringProp(record, "filter_id") ?? "",
        },
      }).groups;
    case "board":
      return evaluateBoardRequest(data, record);
    default:
      throw new Error(`Unsupported conformance view: ${request.view}`);
  }
}

describe("protocol conformance: views.vectors.json", () => {
  const data = buildWorkspace(viewVectors.fixtures);

  test.each(viewVectors.views)("$id: $description", (vector) => {
    const allGroups = evaluateViewRequest(data, vector.request);
    const totalGroups = numberProp(vector.expected, "total_groups");
    if (totalGroups !== undefined) {
      expect(allGroups).toHaveLength(totalGroups);
    }
    const groups =
      "non_empty_only" in vector.expected && vector.expected.non_empty_only
        ? allGroups.filter((group) => group.tasks.length > 0)
        : allGroups;

    expect(groups).toHaveLength(vector.expected.groups.length);
    for (const [index, expected] of vector.expected.groups.entries()) {
      const actual = groups[index];
      expect(actual).toBeDefined();
      if (actual === undefined) continue;
      expect(actual.id).toBe(expected.id);
      expect(actual.overdue).toBe(expected.overdue);
      expect(actual.tasks.map((item) => item.id)).toEqual(expected.task_ids);
      const title = stringProp(expected, "title");
      if (title !== undefined) {
        expect(actual.title).toBe(title);
      }
      if ("civil_date" in expected) {
        expect(actual.civilDate ?? null).toBe(expected.civil_date);
      }
      if ("section_id" in expected) {
        expect(actual.sectionId ?? null).toBe(expected.section_id);
      }
    }
  });
});
