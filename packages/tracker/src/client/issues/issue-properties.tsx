import { useState, type ReactNode } from "react";
import {
  CalendarClock,
  Folder,
  Tag,
  Trash2,
  ThumbsUp,
  UserRoundX,
} from "lucide-react";
import { computePriority, isVoteBoostedPriority } from "#domain/issue.ts";
import { ActorChip, Avatar, Swatch } from "#client/ui/ui.tsx";
import { AbsoluteTime } from "#client/ui/time.tsx";
import type { BootstrapData, IssueDetailData } from "#client/data/api.ts";
import type { IssueChange } from "#client/data/issue-changes.ts";
import { editIssue } from "#client/data/mutations.ts";
import {
  Button,
  Chip,
  CodeBlock,
  DescriptionList,
  Disclosure,
  Section,
  Select,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import { pickDue, pickProperty } from "#client/controls/issue-actions.ts";
import { DueDate } from "#client/due/due-chip.tsx";
import { duePanel } from "#client/due/due-picker.tsx";
import { ParentField } from "#client/hierarchy/parent-field.tsx";
import {
  effortOptions,
  impactOptions,
  parseEffort,
  parseImpact,
  parseUrgency,
  priorityOptions,
  stateOptions,
  teamStates,
  urgencyOptions,
} from "#client/controls/property-options.tsx";

type Props = {
  issue: IssueDetailData;
  bootstrap: BootstrapData;
  disabled: boolean;
  onDelete: () => void;
};

type Update = (change: Exclude<IssueChange, { kind: "move" }>) => void;

/**
 * A property set through the searchable picker or the date picker, shown
 * as its value. Its name is read first ("Assignee: Unassigned").
 */
function PickerField({
  id,
  name,
  disabled,
  open,
  children,
  prefetch,
}: {
  id: string;
  name: string;
  disabled: boolean;
  open: (anchor: HTMLElement) => void;
  /** Fetch what opening needs as the pointer or focus arrives. */
  prefetch?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      id={id}
      className="property-value"
      aria-haspopup="dialog"
      disabled={disabled}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      onClick={(event) => {
        open(event.currentTarget);
      }}
    >
      <span className="ui-sr-only">{name}: </span>
      {children}
    </button>
  );
}

/**
 * Votes count up or down the way they moved; casting one pops the thumb.
 * Only a change animates, never the first render.
 */
function VoteButton({
  issue,
  disabled,
  toggle,
}: {
  issue: IssueDetailData;
  disabled: boolean;
  toggle: () => void;
}) {
  const [seen, setSeen] = useState(issue.voteCount);
  const [tick, setTick] = useState<"up" | "down">();
  if (issue.voteCount !== seen) {
    setTick(issue.voteCount > seen ? "up" : "down");
    setSeen(issue.voteCount);
  }
  return (
    <Button
      id="issue-vote"
      className="vote-button"
      aria-pressed={issue.viewerVoted}
      data-voted={issue.viewerVoted ? "" : undefined}
      data-tick={tick}
      disabled={disabled}
      onClick={toggle}
    >
      <ThumbsUp key={issue.voteCount} aria-hidden="true" />
      <span className="vote-count" data-tick={tick}>
        <span key={issue.voteCount}>{issue.voteCount}</span>
      </span>{" "}
      {issue.voteCount === 1 ? "vote" : "votes"}
    </Button>
  );
}

function PriorityModeIndicator({
  issue,
  disabled,
  update,
}: {
  issue: IssueDetailData;
  disabled: boolean;
  update: Update;
}) {
  const input = {
    impact: issue.impact,
    urgency: issue.urgency,
    voteCount: issue.voteCount,
  };
  if (issue.priorityManual) {
    return (
      <Button
        id="property-priority-auto"
        className="priority-mode-reset"
        disabled={disabled}
        onClick={() => {
          update({ kind: "priorityAuto" });
        }}
      >
        Pinned · Auto
      </Button>
    );
  }
  if (computePriority(input) === 0) return null;
  const voteBoosted = isVoteBoostedPriority(input);
  return (
    <span
      className="priority-mode"
      data-mode="auto"
      data-vote-boosted={voteBoosted ? "" : undefined}
      title={
        voteBoosted
          ? `Boosted by ${String(issue.voteCount)} votes`
          : "Derived from impact and urgency"
      }
    >
      {voteBoosted ? "Auto · +votes" : "Auto"}
    </span>
  );
}

/** Status, priority and its inputs: each a console-ui `Select`. */
function sizingItems(
  issue: IssueDetailData,
  bootstrap: BootstrapData,
  disabled: boolean,
  update: Update,
): DescriptionItem[] {
  return [
    {
      label: "Status",
      value: (
        <Select
          fill
          id="property-state"
          label="Status"
          disabled={disabled}
          value={issue.state.name}
          options={stateOptions(teamStates(bootstrap, issue.teamId))}
          onValueChange={(stateName) => {
            update({ kind: "state", stateName });
          }}
        />
      ),
    },
    {
      label: "Priority",
      value: (
        <span className="property-priority">
          <span className="property-priority-select">
            <Select
              fill
              id="property-priority"
              label="Priority"
              disabled={disabled}
              value={String(issue.priority)}
              options={priorityOptions}
              onValueChange={(priority) => {
                update({ kind: "priority", priority: Number(priority) });
              }}
            />
          </span>
          <PriorityModeIndicator
            issue={issue}
            disabled={disabled}
            update={update}
          />
        </span>
      ),
    },
    {
      label: "Urgency",
      value: (
        <Select
          fill
          id="property-urgency"
          label="Urgency"
          disabled={disabled}
          value={issue.urgency ?? ""}
          options={urgencyOptions}
          onValueChange={(value) => {
            update({ kind: "urgency", urgency: parseUrgency(value) });
          }}
        />
      ),
    },
    {
      label: "Impact",
      value: (
        <Select
          fill
          id="property-impact"
          label="Impact"
          disabled={disabled}
          value={issue.impact ?? ""}
          options={impactOptions}
          onValueChange={(value) => {
            update({ kind: "impact", impact: parseImpact(value) });
          }}
        />
      ),
    },
    {
      label: "Effort",
      value: (
        <Select
          fill
          id="property-effort"
          label="Effort"
          disabled={disabled}
          value={issue.effort ?? ""}
          options={effortOptions}
          onValueChange={(value) => {
            update({ kind: "effort", effort: parseEffort(value) });
          }}
        />
      ),
    },
  ];
}

/** Assignee, project, due date, parent and labels: anchored pickers. */
function pickerItems(issue: IssueDetailData, disabled: boolean) {
  const targets = [issue.identifier];
  return [
    {
      label: "Assignee",
      value: (
        <PickerField
          id="property-assignee"
          name="Assignee"
          disabled={disabled}
          open={(anchor) => {
            pickProperty("assignee", targets, anchor);
          }}
        >
          {issue.assignee === null ? (
            <>
              <UserRoundX aria-hidden="true" />
              <span className="property-text ui-muted">Unassigned</span>
            </>
          ) : (
            <>
              <Avatar actor={issue.assignee} decorative />
              <span className="property-text">{issue.assignee.name}</span>
            </>
          )}
        </PickerField>
      ),
    },
    {
      label: "Project",
      value: (
        <PickerField
          id="property-project"
          name="Project"
          disabled={disabled}
          open={(anchor) => {
            pickProperty("project", targets, anchor);
          }}
        >
          {issue.project === null ? (
            <>
              <Folder aria-hidden="true" />
              <span className="property-text ui-muted">No project</span>
            </>
          ) : (
            <>
              <Swatch color={issue.project.color} />
              <span className="property-text">{issue.project.name}</span>
            </>
          )}
        </PickerField>
      ),
    },
    {
      label: "Due date",
      value: (
        <PickerField
          id="property-due"
          name="Due date"
          disabled={disabled}
          prefetch={duePanel.prefetch}
          open={(anchor) => {
            pickDue(targets, anchor);
          }}
        >
          {issue.dueDate === null ? (
            <>
              <CalendarClock aria-hidden="true" />
              <span className="property-text ui-muted">Set due date</span>
            </>
          ) : (
            <DueDate due={issue.dueDate} state={issue.state.type} />
          )}
        </PickerField>
      ),
    },
    {
      label: "Parent",
      value: <ParentField issue={issue} disabled={disabled} />,
    },
    {
      label: "Labels",
      value: (
        <PickerField
          id="property-labels"
          name="Labels"
          disabled={disabled}
          open={(anchor) => {
            pickProperty("labels", targets, anchor);
          }}
        >
          {issue.labels.length === 0 ? (
            <>
              <Tag aria-hidden="true" />
              <span className="property-text ui-muted">Add labels</span>
            </>
          ) : (
            <span className="ui-chips">
              {issue.labels.map((label) => (
                <Chip key={label.id}>
                  <Swatch color={label.color} />
                  {label.name}
                </Chip>
              ))}
            </span>
          )}
        </PickerField>
      ),
    },
  ];
}

/**
 * The properties rail: console-ui's `DescriptionList` in its rail layout.
 * Each edit shows at once and is saved in order; failures arrive as toasts.
 */
export function IssueProperties({
  issue,
  bootstrap,
  disabled,
  onDelete,
}: Props) {
  const update: Update = (change) => {
    void editIssue(issue.identifier, change);
  };
  const items: DescriptionItem[] = [
    ...sizingItems(issue, bootstrap, disabled, update),
    ...pickerItems(issue, disabled),
    {
      label: "Votes",
      value: (
        <VoteButton
          issue={issue}
          disabled={disabled}
          toggle={() => {
            update({ kind: "vote", voted: !issue.viewerVoted });
          }}
        />
      ),
    },
    {
      label: "Created by",
      value: (
        <span className="created-by">
          <ActorChip actor={issue.creator} />
          <AbsoluteTime value={issue.createdAt} />
        </span>
      ),
    },
  ];
  return (
    <aside className="issue-rail" aria-label="Properties">
      <Section title="Properties">
        <DescriptionList layout="rail" items={items} />
        {issue.sourceMetadata !== null && (
          <div className="ui-section-body">
            <Disclosure title="Imported metadata">
              <CodeBlock
                label="Imported metadata"
                code={JSON.stringify(issue.sourceMetadata, null, 2)}
                wrap
              />
            </Disclosure>
          </div>
        )}
        <div className="ui-section-body">
          <Button variant="danger" disabled={disabled} onClick={onDelete}>
            <Trash2 aria-hidden="true" />
            Delete issue
          </Button>
        </div>
      </Section>
    </aside>
  );
}
