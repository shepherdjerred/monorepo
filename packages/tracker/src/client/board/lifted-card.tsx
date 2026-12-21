import { GripVertical } from "lucide-react";
import type { Issue } from "#client/data/api.ts";
import { effortLabels, kindLabels } from "#client/data/sizing-changes.ts";
import { Chip } from "@shepherdjerred/console-ui";
import { StateIcon } from "#client/ui/icons.tsx";
import { Avatar, Priority, Swatch } from "#client/ui/ui.tsx";
import type { RowProperty } from "#client/views/display-options.ts";

/**
 * The card as it is carried: a still picture of it, with nothing to focus or
 * press, so the page keeps exactly one of each control.
 */
export function LiftedCard({
  issue,
  hidden,
}: {
  issue: Issue;
  hidden: ReadonlySet<RowProperty>;
}) {
  return (
    <div className="lifted-card" data-lifted-card="" aria-hidden="true">
      <div className="card-top">
        <span className="option-icon">
          <StateIcon type={issue.state.type} color={issue.state.color} />
        </span>
        <span className="identifier">{issue.identifier}</span>
        <span className="spacer" />
        <span className="ui-icon-btn drag-handle">
          <GripVertical aria-hidden="true" />
        </span>
      </div>
      <span className="card-title">{issue.title}</span>
      {!hidden.has("labels") && issue.labels.length > 0 && (
        <div className="card-labels">
          <span className="row-labels">
            {issue.labels.slice(0, 6).map((label) => (
              <Chip key={label.id}>
                <Swatch color={label.color} />
                <span className="ui-truncate">{label.name}</span>
              </Chip>
            ))}
          </span>
        </div>
      )}
      <div className="card-bottom">
        <Priority value={issue.priority} compact />
        {!hidden.has("kind") && issue.kind !== null && (
          <span className="card-meta">{kindLabels[issue.kind]}</span>
        )}
        {!hidden.has("effort") && issue.effort !== null && (
          <span className="card-meta">{effortLabels[issue.effort]}</span>
        )}
        {!hidden.has("project") && issue.project !== null && (
          <span className="card-meta">{issue.project.name}</span>
        )}
        <span className="spacer" />
        {!hidden.has("assignee") &&
          (issue.assignee === null ? (
            <span className="unassigned" />
          ) : (
            <Avatar actor={issue.assignee} decorative />
          ))}
      </div>
    </div>
  );
}
