import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@scout-for-lol/design-system/components/card";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { LoadingState } from "@scout-for-lol/design-system/domain/states";
import { QuietRings } from "@scout-for-lol/design-system/art";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { FailureState } from "#src/components/page-notices.tsx";
import {
  getChampionDisplayName,
  gameResultTimestamp,
  classifyGame,
  queueTypeToDisplayString,
} from "@scout-for-lol/data";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";

type Results = RouterOutputs["scoutClient"]["results"];

function resultTitle(game: Results["results"][number]): string {
  const classification = classifyGame(game);
  return classification.kind === "queue"
    ? queueTypeToDisplayString(classification.queue)
    : game.gameMode;
}

/** A scoreboard can show known facts even when the full report lacks inputs. */
export function ScoutClientHistoryView(props: { readonly data: Results }) {
  return (
    <main className="mx-auto grid w-full max-w-5xl grid-cols-[minmax(0,1fr)] gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      <PageTitle title="Recovered games" />
      {props.data.conflicts.map((conflict) => (
        <Card key={conflict.matchId}>
          <CardHeader>
            <CardTitle>{conflict.matchId}</CardTitle>
            <CardDescription>
              Result unresolved. Observations disagree.
            </CardDescription>
          </CardHeader>
        </Card>
      ))}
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
        <Card key={game.matchId}>
          <CardHeader>
            <CardTitle>
              {resultTitle(game)} · {game.matchId}
            </CardTitle>
            <CardDescription>
              {new Date(gameResultTimestamp(game)).toLocaleString()} ·{" "}
              {Math.round(game.durationSeconds / 60).toString()} min
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">
                  Scoreboard for {game.matchId}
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
                      className="border-t border-scout-line"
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
                      <td className="px-3 py-3">
                        {player.win ? "Win" : "Loss"}
                      </td>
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
          </CardContent>
        </Card>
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
