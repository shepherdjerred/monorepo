import type { IconSlot } from "@shepherdjerred/console-ui";
import {
  ArrowUpDown,
  Crosshair,
  Folder,
  Gauge,
  RotateCcw,
  Shapes,
  Zap,
} from "lucide-react";
import type { BootstrapData } from "#client/data/api.ts";
import {
  hrefWith,
  listSearch,
  parseSearch,
  type ListSearch,
} from "#client/routes/search.ts";
import { bulkLabelChange } from "#client/data/bulk-changes.ts";
import { loadedIssue } from "#client/data/mutations.ts";
import { actorNamespace, groupActors } from "#client/controls/actor-order.ts";
import { applyChange } from "#client/controls/issue-actions.ts";
import {
  boardSortOptions,
  effortOptions,
  impactOptions,
  kindOptions,
  parseEffort,
  parseImpact,
  parseIssueKind,
  parseUrgency,
  priorityOptions,
  searchSortOptions,
  sortDirectionSummary,
  sortOptions,
  stateOptions,
  teamStates,
  urgencyOptions,
} from "#client/controls/property-options.tsx";
import {
  hasSearchQuery,
  oppositeSortDirection,
  readDisplay,
  writeDisplay,
} from "#client/views/display-options.ts";
import { Avatar, Swatch } from "#client/ui/ui.tsx";

/** One row of the palette: a command, or a step into a nested list. */
export type PaletteEntry = {
  id: string;
  label: string;
  icon: IconSlot;
  section: string;
  hint?: string | undefined;
  checked?: boolean;
  /** Run the command and keep the palette open, as a label toggle does. */
  stay?: boolean;
  /** Shown whatever is typed: it was made from what is typed. */
  always?: boolean;
  run?: () => void;
  step?: PaletteStep;
};

export type PaletteStep = {
  id: string;
  title: string;
  placeholder: string;
  /** The step's rows; some read what is typed, as a due date does. */
  entries: (query: string) => PaletteEntry[];
  /** The step picks an issue from search results, as "Set parent" does. */
  issues?: { exclude: readonly string[]; pick: (identifier: string) => void };
};

/** The nested lists the palette steps into to set one property. */
export function statusStep(
  identifiers: string[],
  bootstrap: BootstrapData,
): PaletteStep {
  const issues = identifiers.map((identifier) => loadedIssue(identifier));
  const teamId = issues[0]?.teamId ?? "";
  return {
    id: "status",
    title: "Set status",
    placeholder: "Change status to…",
    entries: () =>
      stateOptions(teamStates(bootstrap, teamId)).map((option) => ({
        id: `status:${option.value}`,
        label: option.label,
        icon: option.icon,
        section: "Status",
        checked: issues.every((issue) => issue.state.name === option.value),
        run: () => {
          applyChange(identifiers, { kind: "state", stateName: option.value });
        },
      })),
  };
}

export function priorityStep(identifiers: string[]): PaletteStep {
  return {
    id: "priority",
    title: "Set priority",
    placeholder: "Change priority to…",
    entries: () =>
      priorityOptions.map((option) => ({
        id: `priority:${option.value}`,
        label: option.label,
        icon: option.icon,
        section: "Priority",
        checked: identifiers.every(
          (identifier) =>
            String(loadedIssue(identifier).priority) === option.value,
        ),
        run: () => {
          applyChange(identifiers, {
            kind: "priority",
            priority: Number(option.value),
          });
        },
      })),
  };
}

export function kindStep(identifiers: string[]): PaletteStep {
  return {
    id: "kind",
    title: "Set kind",
    placeholder: "Change kind to…",
    entries: () =>
      kindOptions.map((option) => ({
        id: `kind:${option.value === "" ? "none" : option.value}`,
        label: option.label,
        icon: option.icon,
        section: "Kind",
        checked: identifiers.every(
          (identifier) => (loadedIssue(identifier).kind ?? "") === option.value,
        ),
        run: () => {
          applyChange(identifiers, {
            kind: "issueKind",
            issueKind: parseIssueKind(option.value),
          });
        },
      })),
  };
}

export function urgencyStep(identifiers: string[]): PaletteStep {
  return {
    id: "urgency",
    title: "Set urgency",
    placeholder: "Change urgency to…",
    entries: () =>
      urgencyOptions.map((option) => ({
        id: `urgency:${option.value === "" ? "none" : option.value}`,
        label: option.label,
        icon: option.icon,
        section: "Urgency",
        checked: identifiers.every(
          (identifier) =>
            (loadedIssue(identifier).urgency ?? "") === option.value,
        ),
        run: () => {
          applyChange(identifiers, {
            kind: "urgency",
            urgency: parseUrgency(option.value),
          });
        },
      })),
  };
}

export function impactStep(identifiers: string[]): PaletteStep {
  return {
    id: "impact",
    title: "Set impact",
    placeholder: "Change impact to…",
    entries: () =>
      impactOptions.map((option) => ({
        id: `impact:${option.value === "" ? "none" : option.value}`,
        label: option.label,
        icon: option.icon,
        section: "Impact",
        checked: identifiers.every(
          (identifier) =>
            (loadedIssue(identifier).impact ?? "") === option.value,
        ),
        run: () => {
          applyChange(identifiers, {
            kind: "impact",
            impact: parseImpact(option.value),
          });
        },
      })),
  };
}

export function effortStep(identifiers: string[]): PaletteStep {
  return {
    id: "effort",
    title: "Set effort",
    placeholder: "Change effort to…",
    entries: () =>
      effortOptions.map((option) => ({
        id: `effort:${option.value === "" ? "none" : option.value}`,
        label: option.label,
        icon: option.icon,
        section: "Effort",
        checked: identifiers.every(
          (identifier) =>
            (loadedIssue(identifier).effort ?? "") === option.value,
        ),
        run: () => {
          applyChange(identifiers, {
            kind: "effort",
            effort: parseEffort(option.value),
          });
        },
      })),
  };
}

export function sizingEntries(
  identifiers: string[],
  section: string,
): PaletteEntry[] {
  return [
    {
      id: "set-kind",
      label: "Set kind…",
      icon: <Shapes size={15} />,
      section,
      step: kindStep(identifiers),
    },
    {
      id: "set-urgency",
      label: "Set urgency…",
      icon: <Zap size={15} />,
      section,
      step: urgencyStep(identifiers),
    },
    {
      id: "set-impact",
      label: "Set impact…",
      icon: <Crosshair size={15} />,
      section,
      step: impactStep(identifiers),
    },
    {
      id: "set-effort",
      label: "Set effort…",
      icon: <Gauge size={15} />,
      section,
      step: effortStep(identifiers),
    },
    ...(identifiers.some((identifier) => loadedIssue(identifier).priorityManual)
      ? [
          {
            id: "reset-priority-auto",
            label: "Reset priority to auto",
            icon: <RotateCcw size={15} />,
            section,
            run: () => {
              applyChange(identifiers, { kind: "priorityAuto" });
            },
          },
        ]
      : []),
  ];
}

export function assigneeStep(
  identifiers: string[],
  bootstrap: BootstrapData,
): PaletteStep {
  return {
    id: "assignee",
    title: "Assign to",
    placeholder: "Assign to…",
    entries: () => {
      const assignees = identifiers.map(
        (identifier) => loadedIssue(identifier).assignee?.key ?? null,
      );
      const is = (key: string | null) =>
        assignees.every((value) => value === key);
      // Every session is listed: the palette filters as you type.
      const actors = groupActors(bootstrap.actors, {
        query: "",
        expanded: new Set(
          bootstrap.actors.map((actor) => actorNamespace(actor)),
        ),
      }).flatMap((group) => group.actors);
      return [
        {
          id: "assignee:none",
          label: "Unassigned",
          icon: <span className="unassigned" aria-hidden="true" />,
          section: "Assignee",
          checked: is(null),
          run: () => {
            applyChange(identifiers, { kind: "assignee", assigneeKey: null });
          },
        },
        ...actors.map((actor) => ({
          id: `assignee:${actor.key}`,
          label: `${actor.name} · ${actor.key}`,
          icon: <Avatar actor={actor} decorative />,
          section: "Assignee",
          checked: is(actor.key),
          run: () => {
            applyChange(identifiers, {
              kind: "assignee",
              assigneeKey: actor.key,
            });
          },
        })),
      ];
    },
  };
}

export function labelStep(
  identifiers: string[],
  bootstrap: BootstrapData,
): PaletteStep {
  return {
    id: "labels",
    title: "Labels",
    placeholder: "Toggle labels…",
    entries: () => {
      const issues = identifiers.map((identifier) => loadedIssue(identifier));
      const teamId = issues[0]?.teamId ?? "";
      return bootstrap.labels
        .filter((label) => label.teamId === teamId)
        .map((label) => ({
          id: `label:${label.id}`,
          label: label.name,
          icon: <Swatch color={label.color} />,
          section: "Labels",
          stay: true,
          checked: issues.every((issue) =>
            issue.labels.some(({ name }) => name === label.name),
          ),
          run: () => {
            applyChange(identifiers, bulkLabelChange(issues, label.name));
          },
        }));
    },
  };
}

export function projectStep(
  identifiers: string[],
  bootstrap: BootstrapData,
): PaletteStep {
  return {
    id: "project",
    title: "Move to project",
    placeholder: "Move to project…",
    entries: () => {
      const slugs = identifiers.map(
        (identifier) => loadedIssue(identifier).project?.slug ?? null,
      );
      const is = (slug: string | null) =>
        slugs.every((value) => value === slug);
      return [
        {
          id: "project:none",
          label: "No project",
          icon: <Folder size={15} />,
          section: "Project",
          checked: is(null),
          run: () => {
            applyChange(identifiers, { kind: "project", projectSlug: null });
          },
        },
        ...bootstrap.projects
          .filter(({ archivedAt }) => archivedAt === null)
          .map((project) => ({
            id: `project:${project.slug}`,
            label: project.name,
            icon: <Swatch color={project.color} />,
            section: "Project",
            checked: is(project.slug),
            run: () => {
              applyChange(identifiers, {
                kind: "project",
                projectSlug: project.slug,
              });
            },
          })),
      ];
    },
  };
}

export function sortStep(
  teamKey: string,
  navigate: (to: string) => void,
): PaletteStep {
  return {
    id: "sort",
    title: "Sort issues",
    placeholder: "Sort issues by…",
    entries: () => {
      const { pathname, search } = globalThis.location;
      const onBoard = pathname === "/board";
      const onListSurface =
        pathname === "/issues" || onBoard || pathname.startsWith("/projects/");
      const raw = onListSurface ? parseSearch(search) : { team: teamKey };
      const params = listSearch(raw);
      const display = readDisplay(params);
      const searching = onListSurface && !onBoard && hasSearchQuery(params);
      const activeSort = onBoard ? display.boardSort : display.sort;
      const activeDir = onBoard ? display.boardSortDir : display.sortDir;
      const selectedSort =
        searching && !display.hasExplicitSort ? "relevance" : activeSort;
      const options = onBoard
        ? boardSortOptions
        : searching
          ? searchSortOptions
          : sortOptions;
      const applyParams = (next: ListSearch) => {
        navigate(
          hrefWith(onListSurface ? pathname : "/issues", { ...raw, ...next }),
        );
      };
      return [
        ...options.map((option) => ({
          id: `sort:${option.value}`,
          label: option.label,
          icon: option.icon,
          section: "Order by",
          checked: onListSurface && selectedSort === option.value,
          run: () => {
            applyParams(
              onBoard
                ? writeDisplay(params, {
                    boardSort:
                      option.value === "relevance" ? "board" : option.value,
                  })
                : option.value === "relevance"
                  ? writeDisplay(params, { clearSort: true })
                  : writeDisplay(params, {
                      sort: option.value === "board" ? "updated" : option.value,
                    }),
            );
          },
        })),
        ...(onListSurface &&
        selectedSort !== "board" &&
        selectedSort !== "relevance"
          ? [
              {
                id: "sort:reverse",
                label: `Reverse direction (${sortDirectionSummary(activeSort, oppositeSortDirection(activeDir))})`,
                icon: <ArrowUpDown size={15} />,
                section: "Direction",
                run: () => {
                  const nextDir = oppositeSortDirection(activeDir);
                  applyParams(
                    writeDisplay(
                      params,
                      onBoard
                        ? { boardSort: activeSort, sortDir: nextDir }
                        : { sort: display.sort, sortDir: nextDir },
                    ),
                  );
                },
              },
            ]
          : []),
      ];
    },
  };
}
