import {
  ArrowDownWideNarrow,
  CalendarClock,
  CalendarPlus,
  CaseSensitive,
  CircleDashed,
  Clock,
  Crosshair,
  Folder,
  Gauge,
  GripVertical,
  Hash,
  Rows3,
  Search,
  Shapes,
  SignalHigh,
  ThumbsUp,
  UserRound,
  Zap,
} from "lucide-react";
import {
  EffortSchema,
  ImpactSchema,
  IssueKindSchema,
  UrgencySchema,
  type Effort,
  type Impact,
  type IssueKind,
  type Urgency,
} from "#shared/schema.ts";
import type { BootstrapData } from "#client/data/api.ts";
import {
  effortLabels,
  impactLabels,
  kindLabels,
  urgencyLabels,
} from "#client/data/sizing-changes.ts";
import { priorities, priorityCode } from "#client/data/priority-display.ts";
import {
  EffortGlyph,
  ImpactGlyph,
  KindGlyph,
  PriorityGlyph,
  StateIcon,
  UrgencyGlyph,
} from "#client/ui/icons.tsx";
import type {
  BoardSort,
  GroupBy,
  Sort,
  SortDir,
} from "#client/views/display-options.ts";
import type { ReactElement } from "react";
import type { PickerOption } from "@shepherdjerred/console-ui";

/** A choice with an icon, as palette steps and menus show it. */
export type IconOption = PickerOption & { readonly icon: ReactElement };

type State = BootstrapData["states"][number];

/** A team's statuses in workflow order. */
export function teamStates(bootstrap: BootstrapData, teamId: string) {
  return bootstrap.states
    .filter((state) => state.teamId === teamId)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

export function stateOptions(states: readonly State[]): IconOption[] {
  return states.map((state) => ({
    value: state.name,
    label: state.name,
    icon: <StateIcon type={state.type} color={state.color} />,
  }));
}

// Listed as Linear does: no priority, then urgent down to low.
export const priorityOrder = [0, 1, 2, 3, 4];

export const priorityOptions: IconOption[] = priorityOrder.map((value) => ({
  value: String(value),
  label: priorities[value] ?? "No priority",
  icon: (
    <span className={`priority priority-${String(value)}`}>
      <PriorityGlyph value={value} />
      <span
        className="priority-code"
        aria-hidden="true"
        data-code={priorityCode(value)}
      />
    </span>
  ),
}));

export const kindOrder: readonly IssueKind[] = [
  "bug",
  "feature",
  "improvement",
  "ops",
  "research",
];
export const urgencyOrder: readonly Urgency[] = ["high", "medium", "low"];
export const impactOrder: readonly Impact[] = ["high", "medium", "low"];
export const effortOrder: readonly Effort[] = ["xs", "s", "m", "l", "xl"];

export const kindOptions: IconOption[] = [
  {
    value: "",
    label: "No kind",
    icon: (
      <span className="sizing-glyph kind-none">
        <KindGlyph value={null} />
      </span>
    ),
  },
  ...kindOrder.map((value) => ({
    value,
    label: kindLabels[value],
    icon: (
      <span className={`sizing-glyph kind-${value}`}>
        <KindGlyph value={value} />
      </span>
    ),
  })),
];

export const urgencyOptions: IconOption[] = [
  {
    value: "",
    label: "No urgency",
    icon: (
      <span className="sizing-glyph urgency-none">
        <UrgencyGlyph value={null} />
      </span>
    ),
  },
  ...urgencyOrder.map((value) => ({
    value,
    label: urgencyLabels[value],
    icon: (
      <span className={`sizing-glyph urgency-${value}`}>
        <UrgencyGlyph value={value} />
      </span>
    ),
  })),
];

export const impactOptions: IconOption[] = [
  {
    value: "",
    label: "No impact",
    icon: (
      <span className="sizing-glyph impact-none">
        <ImpactGlyph value={null} />
      </span>
    ),
  },
  ...impactOrder.map((value) => ({
    value,
    label: impactLabels[value],
    icon: (
      <span className={`sizing-glyph impact-${value}`}>
        <ImpactGlyph value={value} />
      </span>
    ),
  })),
];

export const effortOptions: IconOption[] = [
  {
    value: "",
    label: "No effort",
    icon: (
      <span className="sizing-glyph effort-none">
        <EffortGlyph value={null} />
      </span>
    ),
  },
  ...effortOrder.map((value) => ({
    value,
    label: effortLabels[value],
    icon: (
      <span className={`sizing-glyph effort-${value}`}>
        <EffortGlyph value={value} />
      </span>
    ),
  })),
];

export const parseIssueKind = (value: string): IssueKind | null =>
  value === "" ? null : IssueKindSchema.parse(value);
export const parseUrgency = (value: string): Urgency | null =>
  value === "" ? null : UrgencySchema.parse(value);
export const parseImpact = (value: string): Impact | null =>
  value === "" ? null : ImpactSchema.parse(value);
export const parseEffort = (value: string): Effort | null =>
  value === "" ? null : EffortSchema.parse(value);

const triageAxisOptions: (IconOption & {
  value: "kind" | "urgency" | "impact" | "effort";
})[] = [
  { value: "kind", label: "Kind", icon: <Shapes size={14} /> },
  { value: "urgency", label: "Urgency", icon: <Zap size={14} /> },
  { value: "impact", label: "Impact", icon: <Crosshair size={14} /> },
  { value: "effort", label: "Effort", icon: <Gauge size={14} /> },
];

export const sortOptions: (IconOption & { value: Sort })[] = [
  { value: "updated", label: "Last updated", icon: <Clock size={14} /> },
  { value: "created", label: "Last created", icon: <CalendarPlus size={14} /> },
  { value: "priority", label: "Priority", icon: <SignalHigh size={14} /> },
  ...triageAxisOptions,
  { value: "votes", label: "Most votes", icon: <ThumbsUp size={14} /> },
  { value: "due", label: "Due date", icon: <CalendarClock size={14} /> },
  { value: "number", label: "Identifier", icon: <Hash size={14} /> },
  { value: "title", label: "Title", icon: <CaseSensitive size={14} /> },
];

export const searchSortOptions: (IconOption & {
  value: Sort | "relevance";
})[] = [
  { value: "relevance", label: "Relevance", icon: <Search size={14} /> },
  ...sortOptions,
];

export const boardSortOptions: (IconOption & { value: BoardSort })[] = [
  { value: "board", label: "Manual", icon: <GripVertical size={14} /> },
  ...sortOptions,
];

const sortDirectionLabels: Record<
  BoardSort,
  readonly [asc: string, desc: string]
> = {
  board: ["manual order", "manual order"],
  updated: ["oldest to newest", "newest to oldest"],
  created: ["oldest to newest", "newest to oldest"],
  priority: ["urgent to low", "low to urgent"],
  kind: ["bug to research", "research to bug"],
  urgency: ["high to low", "low to high"],
  impact: ["high to low", "low to high"],
  effort: ["XS to XL", "XL to XS"],
  votes: ["fewest to most", "most to fewest"],
  due: ["soonest to latest", "latest to soonest"],
  number: ["oldest to newest", "newest to oldest"],
  title: ["A to Z", "Z to A"],
};

export function sortDirectionSummary(sort: BoardSort, dir: SortDir): string {
  const [asc, desc] = sortDirectionLabels[sort];
  return dir === "asc" ? asc : desc;
}

export const groupOptions: (IconOption & { value: GroupBy })[] = [
  { value: "status", label: "Status", icon: <CircleDashed size={14} /> },
  {
    value: "priority",
    label: "Priority",
    icon: <ArrowDownWideNarrow size={14} />,
  },
  ...triageAxisOptions,
  { value: "project", label: "Project", icon: <Folder size={14} /> },
  { value: "assignee", label: "Assignee", icon: <UserRound size={14} /> },
  { value: "due", label: "Due date", icon: <CalendarClock size={14} /> },
  { value: "none", label: "No grouping", icon: <Rows3 size={14} /> },
];
