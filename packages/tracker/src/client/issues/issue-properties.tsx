import type { ReactNode } from "react";
import { CalendarClock, Folder, Tag, Trash2, UserRoundX } from "lucide-react";
import { ActorChip, Avatar, Swatch } from "#client/ui/ui.tsx";
import { AbsoluteTime } from "#client/ui/time.tsx";
import type { BootstrapData, IssueDetailData } from "#client/data/api.ts";
import { editIssue } from "#client/data/mutations.ts";
import {
  PriorityModeIndicator,
  VoteButton,
  type IssuePropertyUpdate as Update,
} from "./issue-property-controls.tsx";
import {
  Button,
  Chip,
  CodeBlock,
  DescriptionList,
  Disclosure,
  Section,
  Select,
  type DescriptionItem,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { pickDue, pickProperty } from "#client/controls/issue-actions.ts";
import { DueDate } from "#client/due/due-chip.tsx";
import { duePanel } from "#client/due/due-picker.tsx";
import { ParentField } from "#client/hierarchy/parent-field.tsx";
import { IssueAgentSection } from "#client/dispatch/issue-agent-section.tsx";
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
} from "#client/controls/property-options.tsx";

type Props = {
  issue: IssueDetailData;
  bootstrap: BootstrapData;
  onDelete: () => void;
};

/**
 * A property set through the searchable picker or the date picker, shown
 * as its value. Its name is read first ("Assignee: Unassigned").
 */
function PickerField({
  id,
  name,
  open,
  children,
  prefetch,
}: {
  id: string;
  name: string;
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

function selectItem(spec: {
  id: string;
  label: string;
  value: string;
  options: readonly PickerOption[];
  onValueChange: (value: string) => void;
}): DescriptionItem {
  return {
    label: spec.label,
    value: <Select fill {...spec} />,
  };
}

/** Status, priority and its inputs: each a console-ui `Select`. */
function sizingItems(
  issue: IssueDetailData,
  bootstrap: BootstrapData,
  update: Update,
): DescriptionItem[] {
  return [
    selectItem({
      id: "property-state",
      label: "Status",
      value: issue.state.name,
      options: stateOptions(teamStates(bootstrap, issue.teamId)),
      onValueChange: (stateName) => {
        update({ kind: "state", stateName });
      },
    }),
    selectItem({
      id: "property-kind",
      label: "Kind",
      value: issue.kind ?? "",
      options: kindOptions,
      onValueChange: (value) => {
        update({ kind: "issueKind", issueKind: parseIssueKind(value) });
      },
    }),
    {
      label: "Priority",
      value: (
        <span className="property-priority">
          <span className="property-priority-select">
            <Select
              fill
              id="property-priority"
              label="Priority"
              value={String(issue.priority)}
              options={priorityOptions}
              onValueChange={(priority) => {
                update({ kind: "priority", priority: Number(priority) });
              }}
            />
          </span>
          <PriorityModeIndicator issue={issue} update={update} />
        </span>
      ),
    },
    selectItem({
      id: "property-urgency",
      label: "Urgency",
      value: issue.urgency ?? "",
      options: urgencyOptions,
      onValueChange: (value) => {
        update({ kind: "urgency", urgency: parseUrgency(value) });
      },
    }),
    selectItem({
      id: "property-impact",
      label: "Impact",
      value: issue.impact ?? "",
      options: impactOptions,
      onValueChange: (value) => {
        update({ kind: "impact", impact: parseImpact(value) });
      },
    }),
    selectItem({
      id: "property-effort",
      label: "Effort",
      value: issue.effort ?? "",
      options: effortOptions,
      onValueChange: (value) => {
        update({ kind: "effort", effort: parseEffort(value) });
      },
    }),
  ];
}

/** Assignee, project, due date, parent and labels: anchored pickers. */
function pickerItems(issue: IssueDetailData) {
  const targets = [issue.identifier];
  return [
    {
      label: "Assignee",
      value: (
        <PickerField
          id="property-assignee"
          name="Assignee"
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
      value: <ParentField issue={issue} />,
    },
    {
      label: "Labels",
      value: (
        <PickerField
          id="property-labels"
          name="Labels"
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
export function IssueProperties({ issue, bootstrap, onDelete }: Props) {
  const update: Update = (change) => {
    void editIssue(issue.identifier, change);
  };
  const items: DescriptionItem[] = [
    ...sizingItems(issue, bootstrap, update),
    ...pickerItems(issue),
    {
      label: "Votes",
      value: (
        <VoteButton
          issue={issue}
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
          <Button variant="danger" onClick={onDelete}>
            <Trash2 aria-hidden="true" />
            Delete issue
          </Button>
        </div>
      </Section>
      <IssueAgentSection issue={issue} />
    </aside>
  );
}
