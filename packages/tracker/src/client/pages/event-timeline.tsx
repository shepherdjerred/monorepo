import { RouterLink } from "@shepherdjerred/console-client";
import { CodeBlock, Disclosure, Timeline } from "@shepherdjerred/console-ui";
import type { EventData } from "#client/data/api.ts";
import { ActorChip } from "#client/ui/ui.tsx";

/**
 * Workspace and actor events as console-ui's `Timeline`, grouped by day,
 * each with its recorded changes and original source record behind a
 * disclosure.
 */
export function EventTimeline({
  events,
  label,
}: {
  events: readonly EventData[];
  label: string;
}) {
  return (
    <Timeline
      label={label}
      groupByDay
      emptyMessage="No activity yet. Changes will appear here as work moves forward."
      items={events.map((event) => ({
        id: event.id,
        when: event.occurredAt,
        title: (
          <>
            <strong>{event.action.replaceAll("-", " ")}</strong>{" "}
            {event.entityType}{" "}
            {event.issueIdentifier !== null && (
              <RouterLink href={`/issues/${event.issueIdentifier}`}>
                {event.issueIdentifier}
              </RouterLink>
            )}
          </>
        ),
        actor: <ActorChip actor={event.actor} />,
        detail: (
          <Disclosure title="View changes">
            <CodeBlock
              label="Changes"
              wrap
              code={JSON.stringify(event.changes, null, 2)}
            />
            {event.rawSourcePayload !== null && (
              <Disclosure title="Original source record">
                <CodeBlock
                  label="Original source record"
                  wrap
                  code={JSON.stringify(event.rawSourcePayload, null, 2)}
                />
              </Disclosure>
            )}
          </Disclosure>
        ),
      }))}
    />
  );
}
