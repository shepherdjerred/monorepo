import type { Task } from "@shepherdjerred/facet-protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceDialog } from "#app/workspace-dialog.tsx";
import type { WorkspaceData } from "#sync/sync.ts";
import { swatchColor } from "#workspace/palette/swatches.ts";
import {
  activeFilters,
  activeLabels,
  activeProjects,
  inactiveProjectIds,
  sortTasks,
  type Destination,
} from "#workspace/workspace.ts";
import { Icon, type IconName } from "./icons.tsx";

type PaletteItem = {
  id: string;
  group: string;
  label: string;
  meta?: string | undefined;
  shortcut?: string | undefined;
  icon: IconName;
  swatch?: string | undefined;
  run: () => void;
};

function fuzzyScore(text: string, query: string): number {
  const haystack = text.toLowerCase();
  const needle = query.toLowerCase().trim();
  if (needle === "") return 1;
  if (haystack === needle) return 100;
  if (haystack.startsWith(needle)) return 80;
  const idx = haystack.indexOf(needle);
  if (idx !== -1) return 60 - Math.min(idx, 20);
  let pos = 0;
  for (const char of needle) {
    const found = haystack.indexOf(char, pos);
    if (found === -1) return 0;
    pos = found + 1;
  }
  return 20;
}

export function CommandPalette(props: {
  open: boolean;
  data: WorkspaceData;
  canWrite: boolean;
  onClose: () => void;
  onDestination: (destination: Destination) => void;
  onOpenTask: (task: Task) => void;
  onCapture: () => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  onOpenShortcuts: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [wasOpen, setWasOpen] = useState(props.open);
  const inputRef = useRef<HTMLInputElement>(null);

  if (props.open !== wasOpen) {
    setWasOpen(props.open);
    if (props.open) {
      setQuery("");
      setActiveIndex(0);
    }
  }

  useEffect(() => {
    if (!props.open) return;
    const timer = globalThis.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [props.open]);

  const items = useMemo<PaletteItem[]>(() => {
    const actions: PaletteItem[] = [
      ...(props.canWrite
        ? [
            {
              id: "action.add",
              group: "Actions",
              label: "Add task",
              shortcut: "Q",
              icon: "plus" as const,
              run: () => {
                props.onClose();
                props.onCapture();
              },
            },
          ]
        : []),
      {
        id: "go.inbox",
        group: "Views",
        label: "Go to Inbox",
        shortcut: "G I",
        icon: "tray",
        run: () => {
          props.onClose();
          props.onDestination({ kind: "section", section: "inbox" });
        },
      },
      {
        id: "go.today",
        group: "Views",
        label: "Go to Today",
        shortcut: "G T",
        icon: "calendar",
        run: () => {
          props.onClose();
          props.onDestination({ kind: "section", section: "today" });
        },
      },
      {
        id: "go.upcoming",
        group: "Views",
        label: "Go to Upcoming",
        shortcut: "G U",
        icon: "calendar",
        run: () => {
          props.onClose();
          props.onDestination({ kind: "section", section: "upcoming" });
        },
      },
      {
        id: "go.board",
        group: "Views",
        label: "Go to Priority Board",
        shortcut: "G B",
        icon: "board",
        run: () => {
          props.onClose();
          props.onDestination({ kind: "section", section: "board" });
        },
      },
      {
        id: "go.completed",
        group: "Views",
        label: "Go to Completed",
        shortcut: "G C",
        icon: "check",
        run: () => {
          props.onClose();
          props.onDestination({ kind: "section", section: "completed" });
        },
      },
      {
        id: "go.search",
        group: "Actions",
        label: "Open Search",
        shortcut: "/",
        icon: "search",
        run: () => {
          props.onClose();
          props.onOpenSearch();
        },
      },
      {
        id: "action.sidebar",
        group: "Actions",
        label: "Toggle sidebar",
        shortcut: "M",
        icon: "panel-left",
        run: () => {
          props.onClose();
          props.onToggleSidebar();
        },
      },
      {
        id: "go.settings",
        group: "Actions",
        label: "Open Settings",
        icon: "settings",
        run: () => {
          props.onClose();
          props.onOpenSettings();
        },
      },
      {
        id: "action.shortcuts",
        group: "Actions",
        label: "Keyboard shortcuts",
        shortcut: "?",
        icon: "keyboard",
        run: () => {
          props.onClose();
          props.onOpenShortcuts();
        },
      },
    ];

    const projects = activeProjects(props.data.projects)
      .filter((project) => !project.is_inbox)
      .map<PaletteItem>((project) => ({
        id: `project.${project.id}`,
        group: "Projects",
        label: project.name,
        icon: "hash",
        swatch: swatchColor(project.color),
        run: () => {
          props.onClose();
          props.onDestination({ kind: "project", id: project.id });
        },
      }));

    const labels = activeLabels(props.data.labels).map<PaletteItem>(
      (label) => ({
        id: `label.${label.id}`,
        group: "Labels",
        label: `@${label.name}`,
        icon: "tag",
        swatch: swatchColor(label.color),
        run: () => {
          props.onClose();
          props.onDestination({ kind: "label", id: label.id });
        },
      }),
    );

    const filters = activeFilters(props.data.filters).map<PaletteItem>(
      (filter) => ({
        id: `filter.${filter.id}`,
        group: "Filters",
        label: filter.name,
        icon: "filter",
        swatch: swatchColor(filter.color),
        run: () => {
          props.onClose();
          props.onDestination({ kind: "filter", id: filter.id });
        },
      }),
    );

    const inactive = inactiveProjectIds(props.data.projects);
    const projectMap = new Map(
      props.data.projects.map((project) => [project.id, project.name]),
    );
    const tasks = props.data.tasks
      .filter(
        (task) =>
          !task.is_deleted && !task.completed && !inactive.has(task.project_id),
      )
      .sort(sortTasks)
      .map<PaletteItem>((task) => ({
        id: `task.${task.id}`,
        group: "Tasks",
        label: task.title,
        meta: projectMap.get(task.project_id) ?? "Inbox",
        icon: "check",
        run: () => {
          props.onClose();
          props.onOpenTask(task);
        },
      }));

    const all = [...actions, ...projects, ...labels, ...filters, ...tasks];
    if (query.trim() === "") {
      return [...actions, ...projects.slice(0, 6), ...tasks.slice(0, 6)];
    }
    return all
      .map((item) => ({
        item,
        score: Math.max(
          fuzzyScore(item.label, query),
          item.meta === undefined ? 0 : fuzzyScore(item.meta, query) * 0.5,
        ),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map((entry) => entry.item);
  }, [props, query]);

  if (!props.open) return null;
  const boundedIndex =
    items.length === 0 ? 0 : Math.min(activeIndex, items.length - 1);

  return (
    <WorkspaceDialog
      title="Command Palette"
      className="command-palette-dialog"
      onDismiss={props.onClose}
    >
      <div className="command-palette">
        <div className="command-palette-search">
          <Icon name="search" />
          <input
            ref={inputRef}
            type="text"
            aria-label="Command palette search"
            placeholder="Jump to a view, project, task, or action…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(event) => {
              switch (event.key) {
                case "ArrowDown":
                  event.preventDefault();
                  setActiveIndex((i) =>
                    items.length === 0 ? 0 : (i + 1) % items.length,
                  );
                  break;
                case "ArrowUp":
                  event.preventDefault();
                  setActiveIndex((i) =>
                    items.length === 0
                      ? 0
                      : (i - 1 + items.length) % items.length,
                  );
                  break;
                case "Enter":
                  event.preventDefault();
                  items[boundedIndex]?.run();
                  break;
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>

        {items.length === 0 ? (
          <p className="command-palette-empty">
            No matching commands or tasks.
          </p>
        ) : (
          <ul className="command-palette-list" role="listbox">
            {items.map((item, index) => (
              <li
                key={item.id}
                role="option"
                aria-selected={index === boundedIndex}
              >
                <button
                  type="button"
                  className={`command-palette-item${index === boundedIndex ? " is-active" : ""}`}
                  onMouseEnter={() => {
                    setActiveIndex(index);
                  }}
                  onClick={item.run}
                >
                  <span
                    className="command-palette-icon"
                    style={
                      item.swatch === undefined
                        ? undefined
                        : { color: item.swatch }
                    }
                  >
                    <Icon name={item.icon} />
                  </span>
                  <span className="command-palette-label">{item.label}</span>
                  {item.meta === undefined ? null : (
                    <span className="command-palette-meta">{item.meta}</span>
                  )}
                  <span className="command-palette-group">{item.group}</span>
                  {item.shortcut === undefined ? null : (
                    <kbd className="command-palette-kbd">{item.shortcut}</kbd>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </WorkspaceDialog>
  );
}
