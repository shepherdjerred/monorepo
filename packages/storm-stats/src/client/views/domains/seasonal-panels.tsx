import { Calendar, Clock, Sparkles, Trophy } from "lucide-react";
import {
  SeasonalOverviewResponseSchema,
  type SeasonalActiveEventView,
  type SeasonalActivityView,
  type SeasonalOverviewResponse,
  type SeasonalSnapshotView,
} from "@shepherdjerred/storm-stats/shared/seasonal-contracts.ts";
import { SEASONAL_API_PATH } from "@shepherdjerred/storm-stats/shared/routes.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCalendarDayLabel,
  formatCount,
  formatDateTime,
  formatInt,
  formatPercent,
  formatRelativeTime,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  PlayerRowHeader,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import { ProgressBar } from "./domain-shared.tsx";

function activityKindLabel(kind: string): string {
  switch (kind) {
    case "goal":
      return "Community Goal";
    case "doors":
      return "Calendar Doors";
    case "hunt":
      return "Scavenger Hunt";
    case "contest":
      return "Contest";
    default:
      return formatTitleIdentifier(kind);
  }
}

function activityMetricLabel(kind: string): string {
  switch (kind) {
    case "goal":
      return "Contribution";
    case "doors":
      return "Doors Opened";
    case "hunt":
      return "Items Found";
    case "contest":
      return "Score";
    default:
      return "Total";
  }
}

function formatDateRange(firstDay: string, lastDay: string): string {
  return firstDay === lastDay
    ? formatCalendarDayLabel(firstDay)
    : `${formatCalendarDayLabel(firstDay)} – ${formatCalendarDayLabel(lastDay)}`;
}

/**
 * Seasonal events progress, community goals, and activity leaderboards.
 * Loads independently from `/api/v1/seasonal` so it never blocks other tabs.
 */
export function SeasonalEventsPanel() {
  const query = useApiQuery(
    SEASONAL_API_PATH,
    SeasonalOverviewResponseSchema,
    "public",
  );

  return renderQueryGate(query, "Loading seasonal events…", (data, view) => (
    <div
      className={view.stale ? "stack-lg query-results-stale" : "stack-lg"}
      aria-busy={view.stale ? true : undefined}
    >
      <SeasonalEventsContent data={data} />
    </div>
  ));
}

function SeasonalEventsContent({
  data,
}: {
  readonly data: SeasonalOverviewResponse;
}) {
  if (data.snapshot === null) {
    return (
      <div className="panel">
        <div className="panel-header">
          <h2>Seasonal Events</h2>
          <span className="panel-subtitle">
            Community goals, calendars, hunts, and event leaderboards
          </span>
        </div>
        <p className="panel-subtitle">
          No seasonal event snapshot has arrived yet.
        </p>
      </div>
    );
  }

  return <SeasonalSnapshotContent snapshot={data.snapshot} />;
}

function SeasonalSnapshotContent({
  snapshot,
}: {
  readonly snapshot: SeasonalSnapshotView;
}) {
  return (
    <div className="stack-lg">
      <div className="status-strip" role="status">
        <span className="status-strip-item">
          <Sparkles size={14} aria-hidden="true" />
          <span>
            Active events:{" "}
            <strong>{formatInt(snapshot.activeEvents.length)}</strong>
          </span>
        </span>
        <span className="status-strip-item">
          <Calendar size={14} aria-hidden="true" />
          <span>
            Schedule timezone: <strong>{snapshot.timeZone}</strong>
          </span>
        </span>
        <span
          className="status-strip-item"
          title={formatDateTime(snapshot.capturedAt)}
        >
          <Clock size={14} aria-hidden="true" />
          <span>
            Updated: <strong>{formatRelativeTime(snapshot.capturedAt)}</strong>
          </span>
        </span>
      </div>

      {snapshot.activeEvents.length === 0 ? (
        <div className="panel">
          <div className="panel-header">
            <h2>Active Seasonal Events</h2>
            <span className="panel-subtitle">
              Live progress and leaderboards for running events
            </span>
          </div>
          <p className="panel-subtitle">
            No seasonal events are currently running.
          </p>
        </div>
      ) : (
        snapshot.activeEvents.map((event) => (
          <SeasonalActiveEventCard key={event.id} event={event} />
        ))
      )}

      <div className="panel">
        <div className="panel-header">
          <h2>Upcoming Seasonal Events</h2>
          <span className="panel-subtitle">
            Scheduled events on The Storm calendar ({snapshot.timeZone})
          </span>
        </div>
        {snapshot.upcomingEvents.length === 0 ? (
          <p className="panel-subtitle">
            No upcoming seasonal events scheduled.
          </p>
        ) : (
          <ResponsiveTable caption="Upcoming seasonal events" compact>
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Starts</th>
                <th scope="col">Ends</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.upcomingEvents.map((event) => (
                <tr key={event.id}>
                  <th scope="row">{event.title}</th>
                  <td data-label="Starts" title={event.firstDay}>
                    {formatCalendarDayLabel(event.firstDay)}
                  </td>
                  <td data-label="Ends" title={event.lastDay}>
                    {formatCalendarDayLabel(event.lastDay)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>
    </div>
  );
}

function SeasonalActiveEventCard({
  event,
}: {
  readonly event: SeasonalActiveEventView;
}) {
  return (
    <section
      className="panel stack-lg"
      aria-labelledby={`seasonal-event-${event.id}`}
    >
      <div className="panel-header">
        <div className="seasonal-event-heading">
          <h2 id={`seasonal-event-${event.id}`}>{event.title}</h2>
          {event.inGracePeriod ? (
            <span className="pill pill-irregular">Grace Period</span>
          ) : (
            <span className="pill pill-group pill-regular">Active</span>
          )}
        </div>
        <span
          className="panel-subtitle"
          title={`${event.firstDay} to ${event.lastDay}`}
        >
          {formatDateRange(event.firstDay, event.lastDay)} · Currency:{" "}
          <strong>{formatTitleIdentifier(event.currency)}</strong>
        </span>
      </div>

      {event.activities.length === 0 ? (
        <p className="panel-subtitle">
          No tracked activities for this event yet.
        </p>
      ) : (
        <div className="seasonal-activity-grid">
          {event.activities.map((activity) => (
            <SeasonalActivityCard
              key={activity.id}
              eventTitle={event.title}
              activity={activity}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function SeasonalGoalProgress({
  activity,
}: {
  readonly activity: SeasonalActivityView;
}) {
  const ratio = activity.target > 0 ? activity.total / activity.target : 0;
  const pct = Math.min(100, Math.max(0, ratio * 100));
  return (
    <div className="seasonal-goal-progress">
      <div className="domain-bar-card-head">
        <span className="mono">
          <strong>{formatInt(activity.total)}</strong>
          {activity.target > 0 ? ` / ${formatInt(activity.target)}` : ""}
        </span>
        {activity.target > 0 ? (
          <span className="mono">{formatPercent(pct, 1)}</span>
        ) : null}
      </div>
      {activity.target > 0 ? <ProgressBar ratio={ratio} /> : null}
      <div className="domain-bar-card-meta">
        <strong>{formatCount(activity.participants, "participant")}</strong>
      </div>
    </div>
  );
}

function SeasonalCountSummary({
  activity,
}: {
  readonly activity: SeasonalActivityView;
}) {
  const summaryLabel =
    activity.kind === "doors"
      ? "Opened"
      : activity.kind === "hunt"
        ? "Finds"
        : "Total";
  const targetDetail =
    activity.target <= 0
      ? null
      : activity.kind === "doors"
        ? { label: "Calendar", text: formatCount(activity.target, "door") }
        : activity.kind === "hunt"
          ? { label: "Hunt size", text: formatCount(activity.target, "item") }
          : null;

  return (
    <div className="domain-bar-card-meta">
      {summaryLabel}: <strong>{formatInt(activity.total)}</strong>
      {targetDetail === null ? null : (
        <>
          {" "}
          · {targetDetail.label}: <strong>{targetDetail.text}</strong>
        </>
      )}{" "}
      · <strong>{formatCount(activity.participants, "participant")}</strong>
    </div>
  );
}

function SeasonalLeaderboardTable({
  eventTitle,
  activity,
}: {
  readonly eventTitle: string;
  readonly activity: SeasonalActivityView;
}) {
  if (activity.leaders.length === 0) {
    return <p className="panel-subtitle">No leaderboard entries yet.</p>;
  }
  const metricLabel = activityMetricLabel(activity.kind);
  const showLeaderDenominator =
    (activity.kind === "doors" || activity.kind === "hunt") &&
    activity.target > 0;

  return (
    <ResponsiveTable
      caption={`${eventTitle} — ${activity.name} leaderboard`}
      compact
    >
      <thead>
        <tr>
          <th scope="col" className="num-col">
            #
          </th>
          <th scope="col">Player</th>
          <th scope="col" className="num-col">
            {metricLabel}
          </th>
        </tr>
      </thead>
      <tbody>
        {activity.leaders.map((leader, index) => (
          <tr key={leader.uuid}>
            <td data-label="Rank" className="num-col mono">
              {formatInt(index + 1)}
            </td>
            <PlayerRowHeader
              uuid={leader.uuid}
              name={leader.name}
              skinHash={leader.skinHash}
            />
            <td data-label={metricLabel} className="num-col">
              <strong>{formatInt(leader.value)}</strong>
              {showLeaderDenominator ? ` / ${formatInt(activity.target)}` : ""}
            </td>
          </tr>
        ))}
      </tbody>
    </ResponsiveTable>
  );
}

function SeasonalActivityCard({
  eventTitle,
  activity,
}: {
  readonly eventTitle: string;
  readonly activity: SeasonalActivityView;
}) {
  return (
    <div className="domain-bar-card seasonal-activity-card">
      <div className="domain-bar-card-head">
        <h3 className="seasonal-activity-title">
          <Trophy size={14} aria-hidden="true" />
          <span>{activity.name}</span>
        </h3>
        <span className="pill">{activityKindLabel(activity.kind)}</span>
      </div>

      {activity.kind === "goal" ? (
        <SeasonalGoalProgress activity={activity} />
      ) : (
        <SeasonalCountSummary activity={activity} />
      )}

      <SeasonalLeaderboardTable eventTitle={eventTitle} activity={activity} />
    </div>
  );
}
