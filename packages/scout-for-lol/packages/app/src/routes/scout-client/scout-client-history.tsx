import { useQuery } from "@tanstack/react-query";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { LoadingState } from "@scout-for-lol/design-system/domain/states";
import { QuietRings } from "@scout-for-lol/design-system/art";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { queueLabel } from "#src/lib/player/player-feed.ts";
import { FailureState } from "#src/components/page-notices.tsx";
import {
  getChampionDisplayName,
  gameResultTimestamp,
  classifyGame,
} from "@scout-for-lol/data";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";

type Results = RouterOutputs["scoutClient"]["results"];

/** The queue in words: "Custom game", "Ranked Solo". */
function resultTitle(game: Results["results"][number]): string {
  const classification = classifyGame(game);
  if (classification.kind !== "queue") return "League game";
  const { queue } = classification;
  if (queue === "custom") return "Custom game";
  if (queue === "tournament") return "Tournament game";
  return queueLabel(queue) ?? "League game";
}

/** "Oct 10, 2026, 1:00 PM · 30 min". */
function resultWhen(game: Results["results"][number]): string {
  const played = new Date(gameResultTimestamp(game)).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `${played} · ${Math.round(game.durationSeconds / 60).toString()} min`;
}

/** A scoreboard can show known facts even when the full report lacks inputs. */
export function ScoutClientHistoryView(props: { readonly data: Results }) {
  return (
    <main className="mx-auto grid w-full max-w-5xl grid-cols-[minmax(0,1fr)] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      <PageTitle title="Recovered games" />
      {props.data.conflicts.length === 0 ? null : (
        <Panel className="grid gap-1 p-5 sm:p-6">
          <h2 className={SECTION_HEADING}>
            {props.data.conflicts.length === 1
              ? "Result unresolved"
              : `${props.data.conflicts.length.toString()} results unresolved`}
          </h2>
          <p className="m-0 text-scout-subtle">Observations disagree.</p>
        </Panel>
      )}
      {props.data.results.length === 0 && props.data.conflicts.length === 0 ? (
        <PageState
          kind="empty"
          id="recovered-empty"
          title="No recovered games yet"
          detail="Keep Scout Client running while League is open."
          art={<QuietRings />}
        />
      ) : null}
      {props.data.results.map((game) => (
        <Panel key={game.matchId} className="grid gap-3 p-3 sm:p-6">
          <div className="px-2">
            <h2 className={SECTION_HEADING}>{resultTitle(game)}</h2>
            <p className="m-0 text-scout-subtle">{resultWhen(game)}</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">
                Scoreboard for {resultTitle(game)}, {resultWhen(game)}
              </caption>
              <thead className="text-scout-subtle">
                <tr>
                  {[
                    "Player",
                    "Result",
                    "K / D / A",
                    "Gold",
                    "Damage",
                    "CS",
                  ].map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className="whitespace-nowrap px-3 py-2 font-medium"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {game.participants.map((player, index) => (
                  <tr
                    key={
                      player.participantId === null
                        ? `slot:${index.toString()}`
                        : `participant:${player.participantId.toString()}`
                    }
                    className="border-t border-[var(--scout-surface-inset-strong)]"
                  >
                    <th scope="row" className="px-3 py-3 font-medium">
                      <span className="block whitespace-nowrap">
                        {player.name ??
                          (player.identity.kind === "bot"
                            ? "Bot"
                            : "Unknown player")}
                      </span>
                      <span className="text-xs font-normal text-scout-subtle">
                        {getChampionDisplayName(player.championId)}
                      </span>
                    </th>
                    <td className="px-3 py-3">{player.win ? "Win" : "Loss"}</td>
                    <td className="whitespace-nowrap px-3 py-3">
                      {player.kills ?? "—"} / {player.deaths ?? "—"} /{" "}
                      {player.assists ?? "—"}
                    </td>
                    <td className="px-3 py-3">
                      {player.gold?.toLocaleString() ?? "—"}
                    </td>
                    <td className="px-3 py-3">
                      {player.damageToChampions?.toLocaleString() ?? "—"}
                    </td>
                    <td className="px-3 py-3">{player.minions ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      ))}
    </main>
  );
}

export function ScoutClientHistory() {
  const trpc = useTRPC();
  const results = useQuery(
    trpc.scoutClient.results.queryOptions({ limit: 20 }),
  );
  if (results.isPending)
    return <LoadingState label="Loading recovered games…" />;
  return results.isError ? (
    <FriendlyPage>
      <FailureState
        title="Recovered games could not be loaded"
        detail={results.error.message}
        onRetry={() => void results.refetch()}
      />
    </FriendlyPage>
  ) : (
    <ScoutClientHistoryView data={results.data} />
  );
}
