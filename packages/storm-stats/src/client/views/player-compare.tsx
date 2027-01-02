import type { SubmitEvent } from "react";
import {
  PlayerProfileResponseSchema,
  type PlayerProfileResponse,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  displayPlayerName,
  knownPlayerName,
} from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { buildPlayerApiUrl } from "@shepherdjerred/storm-stats/client/api-urls.ts";
import {
  isNotFoundError,
  useApiQuery,
} from "@shepherdjerred/storm-stats/web/api.ts";
import {
  PlayerIdentityLink,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  formatDateTime,
  formatDurationMs,
  formatInt,
  formatPing,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  buildRouteHref,
  DEFAULT_PLAYERS_QUERY,
  navigate,
  playerProfilePath,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { PanelFrame, row, TablePanel } from "./player-profile-panels.tsx";
import { useForumViewer } from "@shepherdjerred/storm-stats/web/forum.ts";
import { verifiedPlayer } from "./player-owner.tsx";

type Profile = PlayerProfileResponse;

function SideBySide({
  first,
  second,
}: {
  readonly first: Profile;
  readonly second: Profile;
}) {
  if (first.player.uuid === second.player.uuid) {
    return (
      <p role="status">
        That’s the same player. Choose someone else to compare.
      </p>
    );
  }
  function metric(label: string, value: (profile: Profile) => string) {
    return row(label, label, [value(first), value(second)]);
  }
  const left = displayPlayerName(first.player.name, first.player.uuid);
  const right = displayPlayerName(second.player.name, second.player.uuid);
  return (
    <TablePanel
      title="Player comparison"
      subtitle="Lifetime totals and latest synced values. A dash means this stat is unavailable."
      headers={["Stat", left, left === right ? `${right} (second)` : right]}
      rows={[
        row("profile", "Open profile", [
          <PlayerIdentityLink key="first" {...first.player} />,
          <PlayerIdentityLink key="second" {...second.player} />,
        ]),
        metric("First seen", ({ player }) =>
          formatDateTime(player.firstSeenAt),
        ),
        metric("Last seen", ({ player }) => formatDateTime(player.lastSeenAt)),
        metric("Active playtime", ({ player }) =>
          formatDurationMs(player.activeMs),
        ),
        metric("Sessions", ({ player }) => formatInt(player.sessionsCount)),
        metric("Longest session", ({ player }) =>
          formatDurationMs(player.longestSessionMs),
        ),
        metric("Average session", ({ player }) =>
          formatDurationMs(player.meanSessionMs),
        ),
        metric("Average latency", ({ player }) => formatPing(player.pingAvgMs)),
        metric("PvP kills", ({ combat }) => formatInt(combat.pvpKills)),
        metric("PvP deaths", ({ combat }) => formatInt(combat.pvpDeaths)),
        metric("Mob kills", ({ combat }) => formatInt(combat.mobKills)),
        metric("Skill power", ({ gameplay }) =>
          gameplay === null ? "—" : formatInt(gameplay.powerLevel),
        ),
        metric("Crystals", ({ gameplay }) =>
          gameplay === null ? "—" : formatInt(gameplay.crystals),
        ),
        metric("Quests completed", ({ gameplay }) =>
          gameplay === null ? "—" : formatInt(gameplay.questsCompleted),
        ),
        metric("S&D wins", ({ gameplay }) =>
          gameplay === null ? "—" : formatInt(gameplay.rwfWins),
        ),
      ]}
    />
  );
}

function validPlayer(target: string) {
  return (
    target.length > 0 &&
    target.length <= 64 &&
    target !== "." &&
    target !== ".."
  );
}
export function PlayerCompare({ data }: { readonly data: Profile }) {
  const me = verifiedPlayer(useForumViewer());
  const target =
    new URLSearchParams(
      "location" in globalThis ? globalThis.location.search : "",
    )
      .get("with")
      ?.trim() ?? "";
  const valid = validPlayer(target);
  const result = useApiQuery(
    valid ? buildPlayerApiUrl(target) : null,
    PlayerProfileResponseSchema,
  );
  const missing =
    result.state.status === "error" &&
    result.state.errors.some((e) => isNotFoundError(e.error));
  const path =
    "location" in globalThis
      ? globalThis.location.pathname
      : playerProfilePath(data.player.uuid);
  function compareWith(value: string) {
    return `${path}?tab=compare&with=${encodeURIComponent(value)}`;
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("with");
    if (typeof value === "string") navigate(compareWith(value.trim()));
  }
  return (
    <div className="stack-lg">
      <PanelFrame
        title={`Compare ${displayPlayerName(data.player.name, data.player.uuid)} with another player`}
      >
        <form className="filter-form" method="get" onSubmit={submit}>
          <input type="hidden" name="tab" value="compare" />
          <div className="field">
            <label htmlFor="compare-name">Exact player name or UUID</label>
            <input
              key={target}
              type="search"
              id="compare-name"
              name="with"
              maxLength={64}
              required
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              defaultValue={knownPlayerName(target) ?? ""}
            />
          </div>
          <button className="btn btn-primary" type="submit">
            Compare
          </button>
          {me !== null && me.uuid !== data.player.uuid ? (
            <SpaLink className="btn" href={compareWith(me.uuid)}>
              Compare with me
            </SpaLink>
          ) : null}
          <SpaLink
            className="btn"
            href={buildRouteHref({
              kind: "players",
              query: {
                ...DEFAULT_PLAYERS_QUERY,
                q: knownPlayerName(target) ?? "",
              },
            })}
          >
            Find a player
          </SpaLink>
        </form>
      </PanelFrame>
      {target === "" ? null : missing || !valid ? (
        <p role="alert">
          No player found. Check the spelling or search for part of the name in
          the player directory.
        </p>
      ) : (
        renderQueryGate(result, "Loading comparison…", (other) => (
          <SideBySide first={data} second={other} />
        ))
      )}
    </div>
  );
}
