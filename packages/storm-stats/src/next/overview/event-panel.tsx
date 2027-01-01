import type { ReactNode } from "react";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import type { OverviewEventResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { Head, Name, Row } from "./parts.tsx";

type Activity = OverviewEventResponse["events"][number]["activities"][number];

/** A hunt and the calendar count how far each player is towards all of it. */
const COUNTS_EACH: ReadonlySet<string> = new Set(["hunt", "doors"]);

/** A picture for each kind of activity the server runs. */
const ACTIVITY_ART: ReadonlyMap<string, string> = new Map([
  ["hunt", itemPictureFile("spyglass")],
  ["goal", itemPictureFile("target")],
  ["doors", itemPictureFile("oak_door")],
  ["contest", itemPictureFile("gold_ingot")],
  ["quests", itemPictureFile("writable_book")],
  ["shop", iconFile("shopkeeper")],
  ["drops", itemPictureFile("rotten_flesh")],
  ["xpBoost", itemPictureFile("experience_bottle")],
  ["npc", itemPictureFile("name_tag")],
]);

function About({ activity }: { readonly activity: Activity }): ReactNode {
  const { kind, total, target, name } = activity;
  if (kind === "goal" && target > 0) {
    const reached = total >= target;
    return (
      <>
        <progress
          className="overviewMeter"
          max={target}
          value={Math.min(total, target)}
          aria-label={name}
        />
        <p className="overviewAbout stormMuted">
          {reached ? <b className="overviewGood">Goal reached. </b> : null}
          {formatInt(total)} of {formatInt(target)}
        </p>
      </>
    );
  }
  if (kind === "hunt")
    return (
      <p className="overviewAbout stormMuted">
        Find all {formatInt(target)} hidden in the world
      </p>
    );
  if (kind === "doors")
    return (
      <p className="overviewAbout stormMuted">One new door opens each day</p>
    );
  return null;
}

function ActivityColumn({
  activity,
}: {
  readonly activity: Activity;
}): ReactNode {
  const { kind, target, leaders, name, participants } = activity;
  const art = ACTIVITY_ART.get(kind);
  return (
    <div className="overviewColumn">
      <div className="overviewColumnTitle">
        <h3>
          {art === undefined ? null : <Picture file={art} />}
          {name}
        </h3>
        <span className="stormMuted">
          {formatCount(participants, "player")}
        </span>
      </div>
      <About activity={activity} />
      <ol className="overviewList">
        {leaders.map((leader, index) => (
          <Row
            key={leader.uuid}
            lead={
              <>
                <span className="overviewRank stormMuted">
                  {String(index + 1)}
                </span>
                <Head player={leader} />
              </>
            }
            title={<Name player={leader} />}
            end={
              <b>
                {formatInt(leader.value)}
                {COUNTS_EACH.has(kind) ? ` of ${formatInt(target)}` : ""}
              </b>
            }
          />
        ))}
      </ol>
    </div>
  );
}

function NextUp({
  next,
}: {
  readonly next: NonNullable<OverviewEventResponse["next"]>;
}): ReactNode {
  return (
    <p className="overviewNext">
      Next up:{" "}
      <SiteLink href="/events">
        <b>{next.title}</b>
      </SiteLink>
      , {formatCalendarDayLabel(next.firstDay)} to{" "}
      {formatCalendarDayLabel(next.lastDay)}
    </p>
  );
}

/** The events running now, or what is next when none is. */
export function EventPanels({
  data,
}: {
  readonly data: OverviewEventResponse;
}): ReactNode {
  const { events, next } = data;
  const action = <SiteLink href="/events">All events</SiteLink>;
  if (events.length === 0)
    return next === null ? null : (
      <Panel title="Events" action={action} flush>
        <NextUp next={next} />
      </Panel>
    );
  return events.map((event, index) => (
    <Panel key={event.id} title={event.title} action={action} flush>
      {event.activities.length === 0 ? (
        <p className="overviewPad">
          On until {formatCalendarDayLabel(event.lastDay)}.
        </p>
      ) : (
        <div className="overviewColumns">
          {event.activities.map((activity) => (
            <ActivityColumn key={activity.id} activity={activity} />
          ))}
        </div>
      )}
      {next === null || index < events.length - 1 ? null : (
        <NextUp next={next} />
      )}
    </Panel>
  ));
}
