import type { ReactNode } from "react";
import {
  PlayerPageGamesSchema,
  type PlayerPageGames,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import {
  formatArenaLabel,
  formatDateTime,
  formatDurationMs,
  formatInt,
  formatPercent,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { FactsPanel, ProfileRead, ProfileTable, type Fact } from "./parts.tsx";

const slashed = (...values: readonly number[]) =>
  values.map((value) => formatInt(value)).join(" / ");

function careerFacts({ record, minigames }: PlayerPageGames): Fact[] {
  const detail = minigames.rwfDetail;
  const basic: Fact[] =
    record === null
      ? []
      : [
          ["Matches", formatInt(record.rwfMatches)],
          ["Wins / losses", slashed(record.rwfWins, record.rwfLosses)],
        ];
  if (detail === null) return basic;
  return [
    ...basic,
    [
      "Kills / deaths / assists",
      slashed(record?.rwfKills ?? 0, record?.rwfDeaths ?? 0, detail.assists),
    ],
    [
      "Accuracy",
      detail.shotsFired > 0
        ? formatPercent((detail.shotsHit / detail.shotsFired) * 100, 0)
        : "—",
    ],
    ["Win streak / best", slashed(detail.winStreak, detail.bestWinStreak)],
    ["Best killstreak", formatInt(detail.bestKillstreak)],
    [
      "Bombs armed / defused / exploded",
      slashed(detail.arms, detail.defuses, detail.explosions),
    ],
    ["Damage dealt", formatInt(detail.damageDealt)],
    ["Kits owned", formatInt(detail.kitsOwned)],
    ["Time played", formatDurationMs(detail.timeMs)],
  ];
}

function SearchAndDestroy({ data }: { readonly data: PlayerPageGames }) {
  const career = careerFacts(data);
  const detail = data.minigames.rwfDetail;
  return (
    <>
      {career.length === 0 ? null : (
        <FactsPanel title="Search and Destroy" items={career} />
      )}
      <ProfileTable
        title="Recent matches"
        columns={{
          headers: ["Map", "Result", "Kit", "K / D / A", "Length", "When"],
          numbers: ["K / D / A", "Length"],
        }}
        empty="No Search and Destroy matches recorded."
        rows={data.minigames.recentRwfMatches.map((match) => ({
          key: match.matchId,
          cells: [
            formatTitleIdentifier(match.mapId),
            formatTitleIdentifier(match.outcome),
            match.kit === null ? "—" : formatTitleIdentifier(match.kit),
            slashed(match.kills, match.deaths, match.assists),
            formatDurationMs(match.durationMs),
            formatDateTime(match.endedAt),
          ],
        }))}
      />
      {detail === null ? null : (
        <>
          <ProfileTable
            title="Kits"
            columns={{
              headers: ["Kit", "Wins / losses", "K / D / A", "Best streak"],
              numbers: ["Wins / losses", "K / D / A", "Best streak"],
            }}
            empty="No kits played."
            rows={detail.kitStats.map((kit) => ({
              key: kit.kit,
              cells: [
                formatTitleIdentifier(kit.kit),
                slashed(kit.wins, kit.losses),
                slashed(kit.kills, kit.deaths, kit.assists),
                formatInt(kit.bestStreak),
              ],
            }))}
          />
          <ProfileTable
            title="Bot bonds"
            columns={{
              headers: ["Bot", "Level", "Won together", "Against"],
              numbers: ["Level", "Won together", "Against"],
            }}
            empty="No bonds with bots yet."
            rows={detail.topBonds.map((bond) => ({
              key: bond.personalityId,
              cells: [
                bond.botName,
                formatInt(bond.level),
                slashed(bond.winsTogether, bond.matchesTogether),
                formatInt(bond.matchesAgainst),
              ],
            }))}
          />
        </>
      )}
    </>
  );
}

function MobArenas({ data }: { readonly data: PlayerPageGames }) {
  const { arenaDetail, recentArenaRuns } = data.minigames;
  const best = Object.entries(data.record?.arenaBestWaves ?? {}).map(
    ([arena, wave]): Fact => [
      `${formatArenaLabel(arena)} best wave`,
      formatInt(wave),
    ],
  );
  const totals: Fact[] =
    arenaDetail === null
      ? []
      : [
          ["Runs", formatInt(arenaDetail.runs)],
          ["Full clears", formatInt(arenaDetail.victories)],
          ["Vaults claimed", formatInt(arenaDetail.vaultsClaimed)],
        ];
  const facts = [...best, ...totals];
  return (
    <>
      {facts.length === 0 ? null : (
        <FactsPanel title="Mob arenas" items={facts} />
      )}
      <ProfileTable
        title="Recent arena runs"
        columns={{
          headers: ["Arena", "Waves", "Class", "K / D", "When"],
          numbers: ["Waves", "K / D"],
        }}
        empty="No arena runs recorded."
        rows={recentArenaRuns.map((run) => ({
          key: run.runId,
          cells: [
            formatArenaLabel(run.arenaId),
            formatInt(run.wavesCleared),
            run.arenaClass === null
              ? "—"
              : formatTitleIdentifier(run.arenaClass),
            slashed(run.kills, run.deaths),
            formatDateTime(run.endedAt),
          ],
        }))}
      />
    </>
  );
}

export function GamesSection({ uuid }: { readonly uuid: string }): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="games"
      schema={PlayerPageGamesSchema}
      label="Loading games"
    >
      {(data) => (
        <>
          <SearchAndDestroy data={data} />
          <MobArenas data={data} />
        </>
      )}
    </ProfileRead>
  );
}
