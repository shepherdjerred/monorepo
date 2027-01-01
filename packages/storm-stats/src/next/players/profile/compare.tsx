import type { ReactNode, SubmitEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { DataTable, Panel } from "@shepherdjerred/storm-theme/react";
import {
  playerPagePath,
  PlayerPageCompareSchema,
  type PlayerPageCompare,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  isNotFoundError,
  useApiQuery,
} from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatDurationMs,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatShortDay } from "@shepherdjerred/storm-stats/next/players/format.ts";
import { ProfileRead } from "./parts.tsx";

const orDash = (value: number | null) =>
  value === null ? "—" : formatInt(value);

const ROWS: readonly (readonly [
  string,
  (player: PlayerPageCompare, nowIso: string) => string,
])[] = [
  ["First seen", (p, now) => formatShortDay(p.firstSeenAt, now)],
  [
    "Last seen",
    (p, now) => {
      if (p.online) return "Online now";
      return p.lastSeenAt === null ? "—" : formatShortDay(p.lastSeenAt, now);
    },
  ],
  ["Time playing", (p) => formatDurationMs(p.activeMs)],
  ["Sessions", (p) => formatInt(p.sessions)],
  ["Longest session", (p) => formatDurationMs(p.longestSessionMs)],
  ["Average session", (p) => formatDurationMs(p.meanSessionMs)],
  ["Average ping", (p) => formatPing(p.pingAvgMs)],
  ["Player kills", (p) => formatInt(p.pvpKills)],
  ["Killed by players", (p) => formatInt(p.pvpDeaths)],
  ["Mobs slain", (p) => formatInt(p.mobKills)],
  ["Skill power", (p) => orDash(p.powerLevel)],
  ["Crystals", (p) => orDash(p.crystals)],
  ["Quests completed", (p) => orDash(p.questsCompleted)],
  ["Search and Destroy wins", (p) => orDash(p.rwfWins)],
];

function SideBySide({
  first,
  second,
  nowIso,
}: {
  readonly nowIso: string;
  readonly first: PlayerPageCompare;
  readonly second: PlayerPageCompare;
}) {
  if (first.uuid === second.uuid)
    return <p role="status">That’s the same player. Choose someone else.</p>;
  const column = (player: PlayerPageCompare, key: string) => ({
    key,
    header: displayPlayerName(player.name, player.uuid),
    align: "end" as const,
    cell: ([, value]: (typeof ROWS)[number]) => value(player, nowIso),
  });
  return (
    <>
      <DataTable
        caption="Player comparison"
        rows={ROWS}
        rowKey={([label]) => label}
        columns={[
          {
            key: "stat",
            header: "Stat",
            rowHeader: true,
            cell: ([label]) => label,
          },
          column(first, "first"),
          column(second, "second"),
        ]}
      />
      <p>
        <SiteLink href={`/player/${second.uuid}`}>
          {displayPlayerName(second.name, second.uuid)}’s page
        </SiteLink>
      </p>
    </>
  );
}

function Against({
  first,
  other,
  nowIso,
}: {
  readonly nowIso: string;
  readonly first: PlayerPageCompare;
  readonly other: string;
}) {
  const query = useApiQuery(
    playerPagePath(other, "compare"),
    PlayerPageCompareSchema,
  );
  const missing =
    query.state.status === "error" &&
    query.state.errors.some((entry) => isNotFoundError(entry.error));
  if (missing)
    return (
      <p role="alert">
        No player found. Use their exact name, or find them in{" "}
        <SiteLink href="/players">Players</SiteLink>.
      </p>
    );
  return (
    <QueryRegion query={query} label="Loading comparison">
      {(second) => <SideBySide first={first} second={second} nowIso={nowIso} />}
    </QueryRegion>
  );
}

/** `.` and `..` would rewrite the address instead of naming a player. */
const isAddressable = (value: string) =>
  value !== "" && value !== "." && value !== "..";

export function CompareSection({
  uuid,
  path,
  other,
  me,
  nowIso,
}: {
  readonly nowIso: string;
  readonly uuid: string;
  /** This player's page address. */
  readonly path: string;
  /** The `with` parameter. */
  readonly other: string;
  /** The signed-in viewer's own player, when it isn't this one. */
  readonly me: string | null;
}): ReactNode {
  const navigate = useNavigate();
  const compareWith = (value: string) =>
    `${path}?tab=compare&with=${encodeURIComponent(value)}`;
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("with");
    if (typeof value === "string" && value.trim() !== "")
      void navigate({ href: compareWith(value.trim()) });
  }
  return (
    <Panel variant="minor" title="Compare">
      <form className="profileForm" onSubmit={submit}>
        <label className="playersField">
          Player name
          <input
            key={other}
            type="search"
            name="with"
            maxLength={64}
            required
            spellCheck={false}
            autoCapitalize="none"
            autoCorrect="off"
            defaultValue={other.length === 36 ? "" : other}
          />
        </label>
        <button type="submit" className="statsButton">
          Compare
        </button>
        {me === null ? null : (
          <SiteLink href={compareWith(me)}>Compare with me</SiteLink>
        )}
      </form>
      {isAddressable(other) ? (
        <ProfileRead
          uuid={uuid}
          section="compare"
          schema={PlayerPageCompareSchema}
          label="Loading comparison"
        >
          {(first) => <Against first={first} other={other} nowIso={nowIso} />}
        </ProfileRead>
      ) : null}
    </Panel>
  );
}
