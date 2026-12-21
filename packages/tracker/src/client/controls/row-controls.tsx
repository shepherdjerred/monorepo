import { Tag } from "lucide-react";
import type { Issue } from "#client/data/api.ts";
import { effortLabels, kindLabels } from "#client/data/sizing-changes.ts";
import { priorities } from "#client/data/priority-display.ts";
import { Avatar, Swatch } from "#client/ui/ui.tsx";
import { Chip, Select, type PickerOption } from "@shepherdjerred/console-ui";
import { applyChange, pickProperty } from "./issue-actions.ts";
import { parseEffort, parseIssueKind } from "./property-options.tsx";

/**
 * Properties edited in place on a list row or a board card. They stay out of
 * the tab order — the row is one tab stop and S, P, A and L open these — and
 * pressing one never opens the peek.
 */
type RowProps = {
  issue: Issue;
  onFocus: () => void;
};

export function RowStatus({
  issue,
  options,
  onFocus,
}: RowProps & { options: readonly PickerOption[] }) {
  return (
    <Select
      variant="icon"
      label={`Status of ${issue.identifier}`}
      value={issue.state.name}
      options={options}
      tabIndex={-1}
      data={{ picker: "state", issue: issue.identifier }}
      onFocus={onFocus}
      onValueChange={(stateName) => {
        applyChange([issue.identifier], { kind: "state", stateName });
      }}
    />
  );
}

export function RowPriority({
  issue,
  options,
  onFocus,
}: RowProps & { options: readonly PickerOption[] }) {
  return (
    <Select
      variant="icon"
      label={`Priority of ${issue.identifier}: ${priorities[issue.priority] ?? "No priority"}`}
      value={String(issue.priority)}
      options={options}
      tabIndex={-1}
      data={{ picker: "priority", issue: issue.identifier }}
      onFocus={onFocus}
      onValueChange={(priority) => {
        applyChange([issue.identifier], {
          kind: "priority",
          priority: Number(priority),
        });
      }}
    />
  );
}

export function RowKind({
  issue,
  options,
  onFocus,
}: RowProps & { options: readonly PickerOption[] }) {
  if (issue.kind === null) {
    return null;
  }
  return (
    <Select
      variant="icon"
      label={`Kind of ${issue.identifier}: ${kindLabels[issue.kind]}`}
      value={issue.kind}
      options={options}
      tabIndex={-1}
      data={{ picker: "kind", issue: issue.identifier }}
      onFocus={onFocus}
      onValueChange={(value) => {
        applyChange([issue.identifier], {
          kind: "issueKind",
          issueKind: parseIssueKind(value),
        });
      }}
    />
  );
}

export function RowEffort({
  issue,
  options,
  onFocus,
}: RowProps & { options: readonly PickerOption[] }) {
  if (issue.effort === null) {
    return null;
  }
  return (
    <Select
      variant="icon"
      label={`Effort of ${issue.identifier}: ${effortLabels[issue.effort]}`}
      value={issue.effort}
      options={options.map(({ value, label }) => ({ value, label }))}
      tabIndex={-1}
      data={{ picker: "effort", issue: issue.identifier }}
      onFocus={onFocus}
      onValueChange={(value) => {
        applyChange([issue.identifier], {
          kind: "effort",
          effort: parseEffort(value),
        });
      }}
    />
  );
}

export function RowAssignee({ issue, onFocus }: RowProps) {
  const name = issue.assignee?.name ?? "Unassigned";
  return (
    <button
      type="button"
      className="row-control row-assignee"
      tabIndex={-1}
      aria-haspopup="dialog"
      aria-label={`Assignee of ${issue.identifier}: ${name}`}
      title={name}
      data-picker="assignee"
      data-issue={issue.identifier}
      onFocus={onFocus}
      onClick={(event) => {
        pickProperty("assignee", [issue.identifier], event.currentTarget);
      }}
    >
      {issue.assignee === null ? (
        <span className="unassigned" aria-hidden="true" />
      ) : (
        <Avatar actor={issue.assignee} decorative />
      )}
    </button>
  );
}

export function RowLabels({
  issue,
  onFocus,
  limit,
}: RowProps & { limit: number }) {
  const shown = issue.labels.slice(0, limit);
  const more = issue.labels.length - shown.length;
  return (
    <button
      type="button"
      className={`row-control row-labels ${issue.labels.length === 0 ? "is-empty" : ""}`}
      tabIndex={-1}
      aria-haspopup="dialog"
      data-picker="labels"
      data-issue={issue.identifier}
      onFocus={onFocus}
      onClick={(event) => {
        pickProperty("labels", [issue.identifier], event.currentTarget);
      }}
    >
      {/* Only screen readers hear the prefix; the labels shown are the rest. */}
      <span className="sr-only">Labels of {issue.identifier}: </span>
      {shown.map((label) => (
        <Chip key={label.id}>
          <Swatch color={label.color} />
          <span className="ui-truncate">{label.name} </span>
        </Chip>
      ))}
      {more > 0 && <span className="ui-count row-labels-more">+{more}</span>}
      {issue.labels.length === 0 && (
        <>
          <Tag size={13} aria-hidden="true" />
          <span className="sr-only">none</span>
        </>
      )}
    </button>
  );
}
