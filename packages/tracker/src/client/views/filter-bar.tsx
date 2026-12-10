import { useRef, useState } from "react";
import { listSearch, type ListSearch } from "#client/routes/search.ts";
import { useListSearch, useSearchWrite } from "#client/routes/navigation.tsx";
import {
  Archive,
  CalendarClock,
  CircleDashed,
  Crosshair,
  Folder,
  Gauge,
  ListFilter,
  PenLine,
  SignalHigh,
  Tag,
  UserRound,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  Button,
  Chip,
  KeyHint,
  Popover,
  type IconSlot,
} from "@shepherdjerred/console-ui";
import { localToday } from "#client/due/dates.ts";
import { duePresetNames, duePresets } from "#client/due/due-filter.ts";
import { duePanel } from "#client/due/due-picker.tsx";
import { notifyError } from "#client/ui/toast.ts";
import type { BootstrapData } from "#client/data/api.ts";
import { useCurrentActor } from "#client/data/identity.ts";
import type { ActorEnvelope } from "#shared/actor.ts";
import { actorNamespace, groupActors } from "#client/controls/actor-order.ts";
import {
  effortOptions,
  impactOptions,
  priorityOptions,
  stateOptions,
  teamStates,
  urgencyOptions,
} from "#client/controls/property-options.tsx";
import { Avatar, Swatch } from "#client/ui/ui.tsx";
import { CommandList, type CommandItem } from "./command-list.tsx";
import {
  filterChips,
  filterFields,
  filterValues,
  meValue,
  setFilter,
  toggleFilterValue,
  type FilterChip,
  type FilterField,
} from "./filters.ts";

const fieldIcons: Record<FilterField, LucideIcon> = {
  state: CircleDashed,
  priority: SignalHigh,
  urgency: Zap,
  impact: Crosshair,
  effort: Gauge,
  assignee: UserRound,
  creator: PenLine,
  label: Tag,
  project: Folder,
  due: CalendarClock,
  archived: Archive,
};

/** The due filter's own row that asks for a day instead of a preset. */
const dueBefore = "before";

type Options = { value: string; label: string; icon?: IconSlot }[];

function actorOptions(
  bootstrap: BootstrapData,
  me: ActorEnvelope,
  withMe: boolean,
): Options {
  const actors = groupActors(bootstrap.actors, {
    query: "",
    expanded: new Set(bootstrap.actors.map((actor) => actorNamespace(actor))),
  }).flatMap((group) => group.actors);
  return [
    ...(withMe
      ? [
          {
            value: meValue,
            label: "Me",
            icon: <Avatar actor={me} decorative />,
          },
        ]
      : []),
    ...actors.map((actor) => ({
      value: actor.key,
      label: actor.name,
      icon: <Avatar actor={actor} decorative />,
    })),
  ];
}

const sizingFilterOptions = (options: readonly Options[number][]): Options => [
  ...options.slice(1),
  ...options.slice(0, 1).map((none) => ({ ...none, value: "none" })),
];

function fieldOptions(
  field: FilterField,
  bootstrap: BootstrapData,
  teamId: string,
  me: ActorEnvelope,
): Options {
  if (field === "urgency") return sizingFilterOptions(urgencyOptions);
  if (field === "impact") return sizingFilterOptions(impactOptions);
  if (field === "effort") return sizingFilterOptions(effortOptions);
  switch (field) {
    case "state": {
      return stateOptions(teamStates(bootstrap, teamId));
    }
    case "priority": {
      return priorityOptions;
    }
    case "assignee": {
      return actorOptions(bootstrap, me, true);
    }
    case "creator": {
      return actorOptions(bootstrap, me, false);
    }
    case "label": {
      return bootstrap.labels
        .filter((label) => label.teamId === teamId)
        .map((label) => ({
          value: label.name,
          label: label.name,
          icon: <Swatch color={label.color} />,
        }));
    }
    case "project": {
      return bootstrap.projects
        .filter(({ archivedAt }) => archivedAt === null)
        .map((project) => ({
          value: project.slug,
          label: project.name,
          icon: <Swatch color={project.color} />,
        }));
    }
    case "due": {
      return [
        ...duePresets.map((preset) => ({
          value: preset,
          label: duePresetNames[preset],
        })),
        { value: dueBefore, label: "Due before…" },
      ];
    }
    case "archived": {
      return [{ value: "true", label: "Include archived issues" }];
    }
  }
}

/** The filters in force, as chips; on a project page the project is the page. */
export function activeFilterChips(
  search: ListSearch,
  bootstrap: BootstrapData,
  projectRoute: boolean,
): FilterChip[] {
  return filterChips(search, bootstrap).filter(
    (chip) => !(projectRoute && chip.field === "project"),
  );
}

/** The search with every chip's filter removed. */
export function withoutFilters(
  search: ListSearch,
  chips: readonly FilterChip[],
): ListSearch {
  let next = search;
  for (const chip of chips) {
    next = setFilter(next, chip.field, []);
  }
  return next;
}

/** Each filter in force as a chip that reopens its field or removes it. */
function FilterChips({
  chips,
  reopen,
  remove,
}: {
  chips: readonly FilterChip[];
  reopen: (field: FilterField) => void;
  remove: (field: FilterField) => void;
}) {
  if (chips.length === 0) {
    return null;
  }
  return (
    <ul className="ui-chips filter-chips" aria-label="Active filters">
      {chips.map((chip) => {
        const Icon = fieldIcons[chip.field];
        return (
          <li key={chip.field}>
            <Chip>
              <button
                type="button"
                className="filter-chip-body"
                onClick={() => {
                  reopen(chip.field);
                }}
              >
                <Icon aria-hidden="true" />
                {/* The spaces keep the name a phrase; the gap lays it out. */}
                <span className="chip-subject">{chip.subject}</span>
                {chip.verb !== "" && (
                  <>
                    {" "}
                    <span className="chip-verb">{chip.verb}</span>
                  </>
                )}
                {chip.values !== "" && (
                  <>
                    {" "}
                    <span className="chip-values">{chip.values}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                className="ui-combobox-chip-remove"
                aria-label={`Remove filter: ${chip.text}`}
                onClick={() => {
                  remove(chip.field);
                }}
              >
                <X aria-hidden="true" />
              </button>
            </Chip>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The one Filter control: pick a field, then its values, with search and
 * multi-select for status and labels, in console-ui's `Popover`. Escape on
 * a field's values steps back to the fields. Active filters show as chips
 * that reopen their field or remove it. Every filter keeps its URL
 * parameter.
 */
export function IssueFilters({
  bootstrap,
  teamKey,
  projectRoute,
}: {
  bootstrap: BootstrapData;
  teamKey: string;
  /** On a project page the project is the page, not a filter. */
  projectRoute: boolean;
}) {
  const search = useListSearch();
  const writeSearch = useSearchWrite();
  const me = useCurrentActor();
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<FilterField>();
  const [pickingDay, setPickingDay] = useState(false);
  const DuePanel = duePanel.current?.DuePanel;
  const input = useRef<HTMLInputElement>(null);
  const team = bootstrap.teams.find(({ key }) => key === teamKey);
  const fields = filterFields.filter(
    (info) => !(projectRoute && info.field === "project"),
  );
  const chips = activeFilterChips(search, bootstrap, projectRoute);
  /** Each change applies to the latest search, so quick picks all land. */
  const write = (change: (current: ListSearch) => ListSearch) => {
    writeSearch((current) => change(listSearch(current)));
  };
  const close = () => {
    setOpen(false);
    setField(undefined);
    setPickingDay(false);
  };
  const info = fields.find((item) => item.field === field);
  const values = field === undefined ? [] : filterValues(search, field);
  const items: CommandItem[] =
    field === undefined
      ? fields.map((item) => {
          const count = filterValues(search, item.field).length;
          return {
            id: item.field,
            label: item.name,
            icon: fieldIcons[item.field],
            ...(count > 0 ? { hint: String(count) } : {}),
          };
        })
      : fieldOptions(field, bootstrap, team?.id ?? "", me).map((option) => ({
          id: option.value,
          label: option.label,
          ...(option.icon === undefined ? {} : { icon: option.icon }),
          checked: values.includes(option.value),
        }));
  const choose = (item: CommandItem) => {
    if (field === undefined) {
      const next = filterFields.find((each) => each.field === item.id)?.field;
      if (next === "due") {
        duePanel.prefetch();
      }
      setField(next);
      return;
    }
    if (field === "due" && item.id === dueBefore) {
      void (async () => {
        try {
          await duePanel.load();
        } catch {
          notifyError("The date picker could not load.");
          return;
        }
        setPickingDay(true);
      })();
      return;
    }
    write((current) => toggleFilterValue(current, field, item.id));
    if (info?.multiple !== true) {
      close();
    }
  };
  return (
    <>
      <Popover
        label="Filter issues"
        open={open}
        initialFocus={input}
        onOpenChange={(next, details) => {
          // Escape on a field's values steps back to the list of fields.
          if (field !== undefined && !next && details.reason === "escape-key") {
            details.cancel();
            if (pickingDay) {
              setPickingDay(false);
            } else {
              setField(undefined);
            }
            return;
          }
          if (next) {
            setOpen(true);
          } else {
            close();
          }
        }}
        trigger={
          <Button id="filter-button" aria-keyshortcuts="f">
            <ListFilter aria-hidden="true" />
            Filter
            <KeyHint keys="f" decorative />
          </Button>
        }
      >
        {pickingDay && DuePanel !== undefined ? (
          <DuePanel
            autoFocus
            value={null}
            today={localToday()}
            clearable={false}
            label="Due on or before"
            inputRef={input}
            onPick={(day) => {
              if (day !== null) {
                write((current) => setFilter(current, "due", [day]));
              }
              close();
            }}
          />
        ) : (
          <CommandList
            key={field ?? "fields"}
            inputRef={input}
            // Stepping into a field, or back out, keeps typing in the list.
            focusOnMount
            label={info === undefined ? "Filter by" : `Filter by ${info.name}`}
            placeholder={info === undefined ? "Filter by…" : `${info.name} is…`}
            items={items}
            {...(field === undefined
              ? {}
              : {
                  back: () => {
                    setField(undefined);
                  },
                })}
            choose={choose}
          />
        )}
      </Popover>
      <FilterChips
        chips={chips}
        reopen={(next) => {
          setField(next);
          setOpen(true);
        }}
        remove={(next) => {
          write((current) => setFilter(current, next, []));
        }}
      />
    </>
  );
}
