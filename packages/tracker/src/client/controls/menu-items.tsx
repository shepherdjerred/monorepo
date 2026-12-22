import {
  Bot,
  CalendarClock,
  CalendarDays,
  CalendarX2,
  CircleDashed,
  Crosshair,
  Folder,
  Gauge,
  Shapes,
  SignalHigh,
  Tag,
  UserRound,
  UserRoundCheck,
  Zap,
} from "lucide-react";
import {
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  Submenu,
} from "@shepherdjerred/console-ui";
import type { BootstrapData, Issue } from "#client/data/api.ts";
import { sendIssuesToAgent } from "#client/dispatch/api.ts";
import { bulkLabelChange } from "#client/data/bulk-changes.ts";
import { currentActor } from "#client/data/identity.ts";
import { shortcutKeys } from "#client/shell/shortcuts.ts";
import { Avatar, Swatch } from "#client/ui/ui.tsx";
import { groupActors } from "./actor-order.ts";
import {
  applyChange,
  assignToMe,
  pickDue,
  pickProperty,
} from "./issue-actions.ts";
import { localToday, quickChoices } from "#client/due/dates.ts";
import { dueLabel } from "#client/due/due-display.ts";
import {
  effortOptions,
  impactOptions,
  kindOptions,
  parseEffort,
  parseImpact,
  parseIssueKind,
  parseUrgency,
  priorityOptions,
  stateOptions,
  teamStates,
  urgencyOptions,
} from "./property-options.tsx";

/**
 * The property submenus of the issue context menu, on console-ui's menu
 * items. A check marks the value every issue it opened on shares.
 */

const shared = <T,>(values: readonly T[]) =>
  values.every((value) => value === values[0]) ? values[0] : undefined;

/** The keys of a shell action, as a menu item's hint. */
export const keysOf = (action: string) => {
  const keys = shortcutKeys(action);
  return keys === undefined ? {} : { shortcut: keys };
};

function SizingSubmenus({ issues }: { issues: readonly Issue[] }) {
  const identifiers = issues.map(({ identifier }) => identifier);
  const issueKind = shared(issues.map((issue) => issue.kind ?? ""));
  const urgency = shared(issues.map((issue) => issue.urgency ?? ""));
  const impact = shared(issues.map((issue) => issue.impact ?? ""));
  const effort = shared(issues.map((issue) => issue.effort ?? ""));
  return (
    <>
      <Submenu icon={Shapes} label="Kind">
        {kindOptions.map((option) => (
          <MenuItem
            key={option.value}
            icon={option.icon}
            checked={issueKind === option.value}
            onSelect={() => {
              applyChange(identifiers, {
                kind: "issueKind",
                issueKind: parseIssueKind(option.value),
              });
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Submenu>
      <Submenu icon={Zap} label="Urgency">
        {urgencyOptions.map((option) => (
          <MenuItem
            key={option.value}
            icon={option.icon}
            checked={urgency === option.value}
            onSelect={() => {
              applyChange(identifiers, {
                kind: "urgency",
                urgency: parseUrgency(option.value),
              });
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Submenu>
      <Submenu icon={Crosshair} label="Impact">
        {impactOptions.map((option) => (
          <MenuItem
            key={option.value}
            icon={option.icon}
            checked={impact === option.value}
            onSelect={() => {
              applyChange(identifiers, {
                kind: "impact",
                impact: parseImpact(option.value),
              });
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Submenu>
      <Submenu icon={Gauge} label="Effort">
        {effortOptions.map((option) => (
          <MenuItem
            key={option.value}
            icon={option.icon}
            checked={effort === option.value}
            onSelect={() => {
              applyChange(identifiers, {
                kind: "effort",
                effort: parseEffort(option.value),
              });
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Submenu>
    </>
  );
}

function AssigneeSubmenu({
  issues,
  bootstrap,
  anchor,
}: {
  issues: readonly Issue[];
  bootstrap: BootstrapData;
  anchor: () => HTMLElement | null;
}) {
  const identifiers = issues.map(({ identifier }) => identifier);
  const assignee = shared(issues.map((issue) => issue.assignee?.key ?? ""));
  const me = currentActor().key;
  const people = groupActors(
    bootstrap.actors.filter(({ key }) => key !== me),
    { query: "", expanded: new Set() },
  ).flatMap((group) => group.actors);
  return (
    <Submenu icon={UserRound} label="Assignee">
      <MenuItem
        icon={UserRoundCheck}
        {...keysOf("i")}
        checked={assignee === me}
        onSelect={() => {
          assignToMe(identifiers);
        }}
      >
        Assign to me
      </MenuItem>
      <MenuItem
        icon={<span className="unassigned" />}
        checked={assignee === ""}
        onSelect={() => {
          applyChange(identifiers, { kind: "assignee", assigneeKey: null });
        }}
      >
        Unassigned
      </MenuItem>
      {people.slice(0, 8).map((actor) => (
        <MenuItem
          key={actor.key}
          icon={<Avatar actor={actor} decorative />}
          checked={assignee === actor.key}
          onSelect={() => {
            applyChange(identifiers, {
              kind: "assignee",
              assigneeKey: actor.key,
            });
          }}
        >
          {actor.name}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        icon={UserRound}
        onSelect={() => {
          const target = anchor();
          if (target !== null) {
            requestAnimationFrame(() => {
              pickProperty("assignee", identifiers, target);
            });
          }
        }}
      >
        Search people and agents…
      </MenuItem>
    </Submenu>
  );
}

function DueSubmenu({
  issues,
  anchor,
}: {
  issues: readonly Issue[];
  anchor: () => HTMLElement | null;
}) {
  const identifiers = issues.map(({ identifier }) => identifier);
  const due = shared(issues.map((issue) => issue.dueDate)) ?? null;
  const today = localToday();
  return (
    <Submenu icon={CalendarClock} label="Due date">
      {quickChoices(today).map((choice) => (
        <MenuItem
          key={choice.id}
          icon={CalendarClock}
          checked={due === choice.day}
          onSelect={() => {
            applyChange(identifiers, { kind: "due", dueDate: choice.day });
          }}
        >
          {`${choice.label} · ${dueLabel(choice.day, today)}`}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        icon={CalendarDays}
        {...keysOf("D")}
        onSelect={() => {
          const target = anchor();
          if (target !== null) {
            requestAnimationFrame(() => {
              pickDue(identifiers, target);
            });
          }
        }}
      >
        Pick a date…
      </MenuItem>
      {due !== null && (
        <MenuItem
          icon={CalendarX2}
          onSelect={() => {
            applyChange(identifiers, { kind: "due", dueDate: null });
          }}
        >
          Clear due date
        </MenuItem>
      )}
    </Submenu>
  );
}

export function PropertyMenus({
  issues,
  bootstrap,
  anchor,
}: {
  issues: readonly Issue[];
  bootstrap: BootstrapData;
  anchor: () => HTMLElement | null;
}) {
  const identifiers = issues.map(({ identifier }) => identifier);
  const [first] = issues;
  if (first === undefined) {
    return null;
  }
  const state = shared(issues.map((issue) => issue.state.name));
  const priority = shared(issues.map((issue) => issue.priority));
  const project = shared(issues.map((issue) => issue.project?.slug ?? ""));
  return (
    <>
      <Submenu icon={CircleDashed} label="Status">
        {stateOptions(teamStates(bootstrap, first.teamId)).map((option) => (
          <MenuItem
            key={option.value}
            icon={option.icon}
            checked={state === option.value}
            onSelect={() => {
              applyChange(identifiers, {
                kind: "state",
                stateName: option.value,
              });
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Submenu>
      <Submenu icon={SignalHigh} label="Priority">
        {priorityOptions.map((option) => (
          <MenuItem
            key={option.value}
            icon={option.icon}
            checked={String(priority) === option.value}
            onSelect={() => {
              applyChange(identifiers, {
                kind: "priority",
                priority: Number(option.value),
              });
            }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Submenu>
      <SizingSubmenus issues={issues} />
      <AssigneeSubmenu issues={issues} bootstrap={bootstrap} anchor={anchor} />
      <Submenu icon={Tag} label="Labels">
        {bootstrap.labels
          .filter(({ teamId }) => teamId === first.teamId)
          .map((label) => (
            <MenuCheckboxItem
              key={label.id}
              icon={<Swatch color={label.color} />}
              checked={issues.every((issue) =>
                issue.labels.some(({ name }) => name === label.name),
              )}
              onCheckedChange={() => {
                applyChange(identifiers, bulkLabelChange(issues, label.name));
              }}
            >
              {label.name}
            </MenuCheckboxItem>
          ))}
      </Submenu>
      <DueSubmenu issues={issues} anchor={anchor} />
      <Submenu icon={Folder} label="Project">
        <MenuItem
          icon={Folder}
          checked={project === ""}
          onSelect={() => {
            applyChange(identifiers, { kind: "project", projectSlug: null });
          }}
        >
          No project
        </MenuItem>
        {bootstrap.projects
          .filter(({ archivedAt }) => archivedAt === null)
          .map((item) => (
            <MenuItem
              key={item.id}
              icon={<Swatch color={item.color} />}
              checked={project === item.slug}
              onSelect={() => {
                applyChange(identifiers, {
                  kind: "project",
                  projectSlug: item.slug,
                });
              }}
            >
              {item.name}
            </MenuItem>
          ))}
      </Submenu>
      <MenuItem
        icon={Bot}
        onSelect={() => {
          void sendIssuesToAgent(identifiers);
        }}
      >
        Send to Agent
      </MenuItem>
    </>
  );
}
