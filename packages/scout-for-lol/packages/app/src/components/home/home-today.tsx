import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Check } from "lucide-react";
import { useState } from "react";
import { HomeFeedRow } from "#src/components/home/home-feed-row.tsx";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/live/live-classes.ts";
import {
  allGuildIds,
  feedLine,
  FEED_PREVIEW,
  toggleGuild,
  visibleFeed,
  type HomeData,
} from "#src/lib/home/home-page.ts";

const NOTHING_YET = "Nothing from your friends this week.";

/** One chip per server; each switches that server's lines on or off. */
function ServerChips(props: {
  guilds: HomeData["guilds"];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Which servers to include"
      className="flex flex-wrap gap-2"
    >
      {props.guilds.map((guild) => {
        const on = props.selected.has(guild.id);
        return (
          <Chip
            key={guild.id}
            pressed={on}
            onClick={() => {
              props.onToggle(guild.id);
            }}
          >
            {on ? (
              <Check
                aria-hidden="true"
                className="size-3.5"
                strokeWidth={2.6}
              />
            ) : null}
            {guild.name}
          </Chip>
        );
      })}
    </div>
  );
}

/** What the viewer's friends did lately, newest first. */
export function HomeToday(props: {
  guilds: HomeData["guilds"];
  feed: HomeData["feed"];
  /** The moment the page was read, which "2 hours ago" counts from. */
  nowMs: number;
}) {
  const [selected, setSelected] = useState(() => allGuildIds(props.guilds));
  const [whole, setWhole] = useState(false);
  const lines = visibleFeed(props.feed, selected);
  const shown = whole ? lines : lines.slice(0, FEED_PREVIEW);
  return (
    <Panel asChild>
      <section aria-labelledby="today-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="today-h" className={SECTION_HEADING}>
            Lately
          </h2>
          {props.guilds.length > 1 ? (
            <ServerChips
              guilds={props.guilds}
              selected={selected}
              onToggle={(id) => {
                setSelected((current) => toggleGuild(current, id));
              }}
            />
          ) : null}
        </div>
        {shown.length === 0 ? (
          <p className="mt-4 mb-0 text-scout-subtle">{NOTHING_YET}</p>
        ) : (
          <ol className="m-0 mt-3.5 grid list-none gap-0.5 p-0 sm:-mx-3.5">
            {shown.map((item) => {
              const line = feedLine(item, props.nowMs);
              return (
                <li key={line.key}>
                  <HomeFeedRow line={line} />
                </li>
              );
            })}
          </ol>
        )}
        {lines.length > FEED_PREVIEW ? (
          <button
            type="button"
            className={`${TEXT_LINK} mt-4 cursor-pointer border-0 bg-transparent p-0 text-base`}
            aria-expanded={whole}
            onClick={() => {
              setWhole((current) => !current);
            }}
          >
            {whole ? "Show fewer" : "See the whole week"}
          </button>
        ) : null}
      </section>
    </Panel>
  );
}
