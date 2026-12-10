import { RouterLink } from "@shepherdjerred/console-client";
import { MessageSquare } from "lucide-react";
import {
  CodeBlock,
  Disclosure,
  Timeline,
  type TimelineItem,
} from "@shepherdjerred/console-ui";
import type { EventData, IssueDetailData } from "#client/data/api.ts";
import { Comment } from "./comment.tsx";

/** "Jerred updated issue AI-12": who, what and the issue it touched. */
function eventTitle(event: EventData) {
  return (
    <>
      {event.actor.name} {event.action.replaceAll("-", " ")} {event.entityType}
      {event.issueIdentifier !== null && (
        <>
          {" "}
          <RouterLink href={`/issues/${event.issueIdentifier}`}>
            {event.issueIdentifier}
          </RouterLink>
        </>
      )}
    </>
  );
}

/** An event's recorded changes, and the source record it was imported from. */
function eventChanges(event: EventData) {
  return (
    <Disclosure title="View changes">
      <CodeBlock
        label={`Changes of ${event.action} ${event.entityType}`}
        code={JSON.stringify(event.changes, null, 2)}
        wrap
      />
      {event.rawSourcePayload !== null && (
        <Disclosure title="Original source record">
          <CodeBlock
            label="Original source record"
            code={JSON.stringify(event.rawSourcePayload, null, 2)}
            wrap
          />
        </Disclosure>
      )}
    </Disclosure>
  );
}

/** Events as console-ui `Timeline` items; `detailed` adds their changes. */
export function eventItems(
  events: readonly EventData[],
  detailed = false,
): TimelineItem[] {
  return events.map((event) => ({
    id: event.id,
    when: event.occurredAt,
    title: eventTitle(event),
    ...(detailed ? { detail: eventChanges(event) } : {}),
  }));
}

function timelineItemIso(item: TimelineItem): string {
  return new Date(item.when).toISOString();
}

/**
 * An issue's comments and changes in one console-ui `Timeline`, oldest
 * first, split by day. A comment is the event's own body, with its editor.
 */
export function IssueTimeline({
  issue,
  events,
  disabled,
}: {
  issue: IssueDetailData;
  events: readonly EventData[];
  disabled: boolean;
}) {
  const comments: TimelineItem[] = issue.comments.map((comment) => ({
    id: comment.id,
    when: comment.createdAt,
    icon: MessageSquare,
    iconLabel: "Comment",
    title: `${comment.author.name} commented${comment.editedAt === null ? "" : " · edited"}`,
    detail: (
      <Comment
        identifier={issue.identifier}
        comment={comment}
        disabled={disabled}
      />
    ),
  }));
  // A comment's own "created" event is the comment itself.
  const changes = eventItems(
    events.filter(
      (event) => event.entityType !== "comment" || event.action !== "created",
    ),
  );
  const items = [...comments, ...changes].sort(
    (a, b) =>
      timelineItemIso(a).localeCompare(timelineItemIso(b)) ||
      a.id.localeCompare(b.id),
  );
  return (
    <Timeline
      label={`Activity on ${issue.identifier}`}
      items={items}
      groupByDay
      emptyMessage="No activity yet. Changes will appear here as work moves forward."
    />
  );
}
