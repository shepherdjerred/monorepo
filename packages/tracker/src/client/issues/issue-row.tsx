import type { CSSProperties, Ref } from "react";
import { useViewTransitionState } from "#client/routes/view-transitions.ts";
import { RouterLink } from "@shepherdjerred/console-client";
import { CalendarClock, ChevronRight, Plus } from "lucide-react";
import type { Issue } from "#client/data/api.ts";
import { IconButton, type PickerOption } from "@shepherdjerred/console-ui";
import {
  RowAssignee,
  RowEffort,
  RowKind,
  RowLabels,
  RowPriority,
  RowStatus,
} from "#client/controls/row-controls.tsx";
import { Avatar, Priority, Swatch } from "#client/ui/ui.tsx";
import {
  EffortGlyph,
  ImpactGlyph,
  KindGlyph,
  StateIcon,
  UrgencyGlyph,
} from "#client/ui/icons.tsx";
import { RelativeTime } from "#client/ui/time.tsx";
import { isPlainClick } from "#client/shell/route.ts";
import { pickDue } from "#client/controls/issue-actions.ts";
import { RowDue } from "#client/due/due-chip.tsx";
import { SubIssueBadge } from "#client/hierarchy/progress.tsx";
import { AgentRowPill } from "#client/dispatch/agent-row-pill.tsx";
import type { AgentAssignment } from "@shepherdjerred/agent-identity/dispatch-contract";
import type { RowProperty } from "#client/views/display-options.ts";
import type { GroupHeader } from "#client/views/grouping.ts";

export type RowOptions = {
  states: readonly PickerOption[];
  priorities: readonly PickerOption[];
  kinds: readonly PickerOption[];
  efforts: readonly PickerOption[];
  hidden: ReadonlySet<RowProperty>;
  assignments?: Readonly<Record<string, AgentAssignment>>;
};

type Placement = {
  index: number;
  measure: Ref<HTMLLIElement>;
  style: CSSProperties;
};

function IssueRowMeta({
  issue,
  options,
  onFocus,
}: {
  issue: Issue;
  options: RowOptions;
  onFocus: () => void;
}) {
  const { hidden } = options;
  return (
    <>
      <SubIssueBadge
        done={issue.completedChildCount}
        total={issue.childCount}
      />
      {!hidden.has("labels") && (
        <RowLabels issue={issue} onFocus={onFocus} limit={2} />
      )}
      {!hidden.has("kind") && issue.kind !== null && (
        <RowKind issue={issue} options={options.kinds} onFocus={onFocus} />
      )}
      {!hidden.has("effort") && issue.effort !== null && (
        <RowEffort issue={issue} options={options.efforts} onFocus={onFocus} />
      )}
      {!hidden.has("project") && issue.project !== null && (
        <RouterLink
          className="row-project"
          href={`/projects/${issue.project.slug}`}
          tabIndex={-1}
          title={issue.project.name}
        >
          <Swatch color={issue.project.color} />
          <span className="row-project-name">{issue.project.name}</span>
        </RouterLink>
      )}
      {issue.voteCount > 0 && (
        <span className="row-votes">
          <span aria-hidden="true">↑ </span>
          {issue.voteCount}
          <span className="sr-only"> votes</span>
        </span>
      )}
      {!hidden.has("due") && (
        <RowDue
          issue={issue}
          onFocus={onFocus}
          open={(anchor) => {
            pickDue([issue.identifier], anchor);
          }}
        />
      )}
      {!hidden.has("date") && (
        <RelativeTime
          className="row-date"
          value={issue.updatedAt}
          style="narrow"
        />
      )}
      {!hidden.has("assignee") && (
        <RowAssignee issue={issue} onFocus={onFocus} />
      )}
    </>
  );
}

export function IssueRowItem({
  issue,
  position,
  setSize,
  placement,
  options,
  state,
  actions,
}: {
  issue: Issue;
  position: number;
  setSize: number;
  placement: Placement;
  options: RowOptions;
  /** `fresh`: another session created this row a moment ago. */
  state: {
    current: boolean;
    tabbable: boolean;
    selected: boolean;
    fresh: boolean;
  };
  actions: {
    focus: () => void;
    open: () => void;
    toggle: () => void;
    extend: () => void;
  };
}) {
  // The row's identifier and title morph into the issue page and back.
  const morph = useViewTransitionState(`/issues/${issue.identifier}`);
  return (
    <li
      className="issue-row"
      ref={placement.measure}
      data-index={placement.index}
      data-row-issue={issue.identifier}
      data-selected={state.selected}
      data-fresh={state.fresh ? "" : undefined}
      data-vt-subject={morph ? "" : undefined}
      aria-posinset={position}
      aria-setsize={setSize}
      style={placement.style}
    >
      <input
        type="checkbox"
        className="row-check"
        tabIndex={-1}
        aria-label={`Select ${issue.identifier}`}
        checked={state.selected}
        onChange={() => {
          // Handled on click, where Shift is known.
        }}
        onClick={(event) => {
          if (event.shiftKey) {
            event.preventDefault();
            actions.extend();
          } else {
            actions.toggle();
          }
        }}
      />
      <RowPriority
        issue={issue}
        options={options.priorities}
        onFocus={actions.focus}
      />
      <RowStatus
        issue={issue}
        options={options.states}
        onFocus={actions.focus}
      />
      <RouterLink
        className="issue-row-main"
        href={`/issues/${issue.identifier}`}
        data-issue-row={issue.identifier}
        aria-current={state.current ? "true" : undefined}
        tabIndex={state.tabbable ? 0 : -1}
        onFocus={actions.focus}
        onClick={(event) => {
          // Shift-click picks a range, as in a file list; Cmd/Ctrl-click
          // and the middle button still open a new tab.
          if (event.shiftKey && event.button === 0) {
            event.preventDefault();
            actions.extend();
          } else if (isPlainClick(event)) {
            event.preventDefault();
            actions.open();
          }
        }}
      >
        <span className="row-id">
          <span className="identifier">{issue.identifier}</span>
          {issue.parent !== null && (
            <span className="row-parent" title={issue.parent.title}>
              <span className="sr-only">sub-issue of </span>
              {issue.parent.identifier}
              <span aria-hidden="true"> ›</span>
            </span>
          )}
        </span>
        <span className="issue-row-subject">
          <span className="issue-row-title">{issue.title}</span>
          <AgentRowPill assignment={options.assignments?.[issue.identifier]} />
        </span>
      </RouterLink>
      <IssueRowMeta issue={issue} options={options} onFocus={actions.focus} />
    </li>
  );
}

type SizingGroupMark = Extract<
  GroupHeader["mark"],
  { type: "kind" | "urgency" | "impact" | "effort" }
>;

function SizingMarkIcon({ mark }: { mark: SizingGroupMark }) {
  switch (mark.type) {
    case "kind": {
      return (
        <span className={`sizing-glyph kind-${mark.issueKind ?? "none"}`}>
          <KindGlyph value={mark.issueKind} />
        </span>
      );
    }
    case "urgency": {
      return (
        <span className={`sizing-glyph urgency-${mark.urgency ?? "none"}`}>
          <UrgencyGlyph value={mark.urgency} />
        </span>
      );
    }
    case "impact": {
      return (
        <span className={`sizing-glyph impact-${mark.impact ?? "none"}`}>
          <ImpactGlyph value={mark.impact} />
        </span>
      );
    }
    case "effort": {
      return (
        <span className={`sizing-glyph effort-${mark.effort ?? "none"}`}>
          <EffortGlyph value={mark.effort} />
        </span>
      );
    }
  }
}

export function GroupMarkIcon({ header }: { header: GroupHeader }) {
  const { mark } = header;
  switch (mark.type) {
    case "state": {
      return <StateIcon type={mark.state.type} color={mark.state.color} />;
    }
    case "priority": {
      return <Priority value={mark.priority} />;
    }
    case "kind":
    case "urgency":
    case "impact":
    case "effort": {
      return <SizingMarkIcon mark={mark} />;
    }
    case "project": {
      return mark.color === undefined ? null : <Swatch color={mark.color} />;
    }
    case "assignee": {
      return mark.actor === null ? (
        <span className="unassigned" aria-hidden="true" />
      ) : (
        <Avatar actor={mark.actor} decorative />
      );
    }
    case "due": {
      return (
        <CalendarClock
          size={14}
          className="due-group-mark"
          data-bucket={mark.bucket}
        />
      );
    }
  }
}

/** A group's heading, with its count, a collapse toggle and quick create. */
export function GroupHeading({
  header,
  toggle,
  create,
  focusable = true,
}: {
  header: GroupHeader;
  toggle: () => void;
  create: (() => void) | undefined;
  focusable?: boolean;
}) {
  return (
    <div
      className="group-heading"
      data-collapsed={header.collapsed}
      data-empty={header.empty}
    >
      <h3 className="group-title">
        <button
          type="button"
          className="group-toggle"
          aria-expanded={!header.collapsed}
          tabIndex={focusable ? undefined : -1}
          onClick={toggle}
        >
          <ChevronRight
            size={14}
            className="group-chevron"
            aria-hidden="true"
          />
          {/* The group's own glyph beside its word, as a status reads. */}
          <span className="option-icon" aria-hidden="true">
            <GroupMarkIcon header={header} />
          </span>
          <span>{header.label}</span>
          <span className="ui-count">{header.count}</span>
        </button>
      </h3>
      {create !== undefined && (
        <IconButton
          icon={Plus}
          label={`Create issue in ${header.label}`}
          {...(focusable ? {} : { tabIndex: -1 })}
          onClick={create}
        />
      )}
    </div>
  );
}
