import {
  Bot,
  Compass,
  Crosshair,
  Gem,
  Pickaxe,
  Shield,
  Skull,
  Store,
  Swords,
  Trophy,
} from "lucide-react";
import type {
  PlayerArenaDetail,
  PlayerRwfDetail,
  PlayerVanillaStats,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  PlayerEconomyCard,
  PlayerGameplayCard,
  PlayerMinigamesCard,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  buildLiveMapUrl,
  formatArenaLabel,
  formatCount,
  formatCredits,
  formatCrystals,
  formatDistanceKm,
  formatDurationMs,
  formatInt,
  formatKdr,
  formatPercent,
  formatRelativeTime,
  formatStarRating,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import {
  kpi,
  KpiGrid,
  kv,
  KvPanel,
  row,
  TablePanel,
  type KpiSpec,
  type KvPair,
} from "./player-profile-panels.tsx";

const RWF_KITS_TOTAL = 24;
const fi = formatInt;
const ft = formatTitleIdentifier;
const fd = formatDistanceKm;
const slash = (...vals: readonly number[]) =>
  vals.map((v) => fi(v)).join(" / ");
const pickNum = <T,>(obj: T | null, fn: (item: T) => number): number =>
  obj === null ? 0 : fn(obj);
const winPill = (won: boolean, label: string) => (
  <span className={won ? "pill pill-group pill-regular" : "pill"}>{label}</span>
);

export function PlayerSurvivalPanel({
  vanilla,
  economy,
}: {
  readonly vanilla: PlayerVanillaStats | null;
  readonly economy: PlayerEconomyCard;
}) {
  const graves: KvPair[] = [
    kv("Graves Created", fi(economy.gravesCreated)),
    kv("Graves Recovered", fi(economy.gravesRecovered)),
    kv("Graves Expired", fi(economy.gravesExpired)),
    kv("Deposit Banks", fi(economy.depositBanksCount)),
  ];
  if (vanilla === null) {
    return (
      <div className="stack-lg">
        <div className="panel">
          <p className="panel-subtitle">
            No Minecraft vanilla survival statistics have been synced yet.
          </p>
        </div>
        <KvPanel title="Graves & Deposit Banks" items={graves} />
      </div>
    );
  }

  const v = vanilla;
  const totalDist =
    v.distanceWalkCm +
    v.distanceSprintCm +
    v.distanceBoatCm +
    v.distanceElytraCm +
    v.distanceHorseCm;
  const bosses = Object.entries(v.bossesSlain).sort((a, b) => b[1] - a[1]);
  const totalBosses = bosses.reduce((sum, [, c]) => sum + c, 0);
  const survKpis: KpiSpec[] = [
    kpi(
      "Blocks Mined",
      Pickaxe,
      fi(v.blocksMined),
      `${fi(v.oresMined)} ores · ${fi(v.blocksPlaced)} placed`,
    ),
    kpi(
      "Distance Travelled",
      Compass,
      fd(totalDist),
      `Elytra: ${fd(v.distanceElytraCm)}`,
    ),
    kpi("Bosses Slain", Skull, fi(totalBosses), `${fi(v.raidsWon)} raids won`),
    kpi(
      "Damage Dealt",
      Shield,
      fi(v.damageDealt),
      `Taken ${fi(v.damageTaken)} · Blocked ${fi(v.damageBlocked)}`,
    ),
  ];
  const bossItems =
    bosses.length === 0
      ? [kv("Bosses Slain", "0")]
      : bosses.map(([b, c]) => kv(ft(b), fi(c), true));

  return (
    <div className="stack-lg">
      <KpiGrid ariaLabel="Survival summary metrics" items={survKpis} />
      <div className="grid-2">
        <KvPanel
          title="Mining & Crafting"
          items={[
            kv("Blocks Mined", fi(v.blocksMined)),
            kv("Ores Mined", fi(v.oresMined)),
            kv("Blocks Placed", fi(v.blocksPlaced)),
            kv("Items Crafted", fi(v.itemsCrafted)),
          ]}
        />
        <KvPanel
          title="Travel Distances"
          subtitle={`Total ${fd(totalDist)}`}
          items={[
            kv("Walking", fd(v.distanceWalkCm), true),
            kv("Sprinting", fd(v.distanceSprintCm), true),
            kv("Boat", fd(v.distanceBoatCm), true),
            kv("Elytra", fd(v.distanceElytraCm), true),
            kv("Horse", fd(v.distanceHorseCm), true),
          ]}
        />
        <KvPanel
          title="Bosses Slain"
          subtitle={`${fi(totalBosses)} total`}
          items={bossItems}
        />
        <KvPanel
          title="Survival Activities"
          items={[
            kv("Fish Caught", fi(v.fishCaught)),
            kv("Villager Trades", fi(v.villagerTrades)),
            kv("Raids Won", fi(v.raidsWon)),
            kv("Chests Opened", fi(v.chestsOpened)),
            kv("Animals Bred", fi(v.animalsBred)),
          ]}
        />
        <KvPanel
          title="Combat Damage"
          items={[
            kv("Damage Dealt", fi(v.damageDealt), true),
            kv("Damage Taken", fi(v.damageTaken), true),
            kv("Damage Blocked", fi(v.damageBlocked), true),
            kv("Vanilla Mob Kills", fi(v.mobKillsVanilla), true),
          ]}
        />
        <KvPanel title="Graves & Deposit Banks" items={graves} />
      </div>
    </div>
  );
}

export function PlayerEconomyPanel({
  gameplay,
  economy,
}: {
  readonly gameplay: PlayerGameplayCard | null;
  readonly economy: PlayerEconomyCard;
}) {
  const townName = gameplay?.townName ?? null;
  const townRole = gameplay?.townRole ?? null;
  const townDetail =
    townName === null
      ? "No camp or town"
      : `${gameplay?.townKind === "camp" ? "Camp" : "Town"}${townRole === null ? "" : ` · ${ft(townRole)}`} · ${formatCount(gameplay?.townClaims ?? 0, "chunk")}`;
  const plotRows = economy.creativePlots.map((p) =>
    row(
      `${String(p.plotX)}:${String(p.plotZ)}`,
      <>
        <div>{p.name ?? `Plot (${String(p.plotX)}, ${String(p.plotZ)})`}</div>
        {p.description === null ? null : (
          <div className="panel-subtitle">{p.description}</div>
        )}
      </>,
      [
        p.biome === null ? "Default" : ft(p.biome),
        formatStarRating(p.avgRating ?? 0, p.ratingCount),
        fi(p.trustedCount),
        <a
          key="map"
          href={buildLiveMapUrl("creative", p.worldX, p.worldZ)}
          target="_blank"
          rel="noopener noreferrer"
        >
          View Map
        </a>,
      ],
    ),
  );

  return (
    <div className="stack-lg">
      <KpiGrid
        ariaLabel="Player economy summary"
        items={[
          kpi(
            "Crystal Balance",
            Gem,
            formatCrystals(gameplay?.crystals ?? 0),
            `RWF Credits: ${formatCredits(gameplay?.rwfCredits ?? 0)}`,
          ),
          kpi(
            "Camp & Town",
            Compass,
            townName ?? "Wilderness",
            <>
              {townDetail} · <SpaLink href="/economy?tab=towns">Towns</SpaLink>
            </>,
          ),
          kpi(
            "Chest Shops",
            Store,
            fi(economy.chestShopsOwned),
            `${formatCount(economy.merchantTrades, "trade")} · ${formatCrystals(economy.merchantRevenue)} revenue`,
          ),
        ]}
      />
      <KvPanel
        title="Holdings, Parcels & Infrastructure"
        items={[
          kv("Chest Shops Owned", fi(economy.chestShopsOwned)),
          kv("Merchant Trades", fi(economy.merchantTrades)),
          kv("Merchant Revenue", formatCrystals(economy.merchantRevenue)),
          kv("Market Parcels Owned", fi(economy.marketParcelsOwned)),
          kv("Homes Set", fi(economy.homesCount)),
          kv("Stargates", fi(economy.stargateCount)),
        ]}
      />
      <TablePanel
        title="Creative Plots"
        subtitle={`${fi(economy.creativePlots.length)} plots owned`}
        emptyText="No Creative plots claimed yet."
        compact={false}
        headers={["Plot", "Biome", "Rating", "+Trusted", "+LiveMap"]}
        rows={plotRows}
      />
    </div>
  );
}

function buildRwfKpis(
  g: PlayerGameplayCard | null,
  rwf: PlayerRwfDetail | null,
  arena: PlayerArenaDetail | null,
): KpiSpec[] {
  const gp = (fn: (d: PlayerGameplayCard) => number) => pickNum(g, fn);
  const rp = (fn: (d: PlayerRwfDetail) => number) => pickNum(rwf, fn);
  const ap = (fn: (d: PlayerArenaDetail) => number) => pickNum(arena, fn);
  const matches = gp((d) => d.rwfMatches);
  const wins = gp((d) => d.rwfWins);
  const kills = gp((d) => d.rwfKills);
  const deaths = gp((d) => d.rwfDeaths);
  const shots = rp((d) => d.shotsFired);
  const winRate = matches > 0 ? (wins / matches) * 100 : 0;
  const acc =
    shots > 0
      ? `Accuracy ${formatPercent((rp((d) => d.shotsHit) / shots) * 100, 1)}`
      : "No shots fired";
  return [
    kpi(
      "Search & Destroy",
      Swords,
      `${fi(wins)}W – ${fi(gp((d) => d.rwfLosses))}L`,
      `${fi(matches)} matches · ${formatPercent(winRate, 1)} win rate`,
    ),
    kpi(
      "RWF K/D Ratio",
      Crosshair,
      formatKdr(kills, deaths),
      `${fi(kills)}K / ${fi(deaths)}D / ${fi(rp((d) => d.assists))}A`,
    ),
    kpi(
      "Kits Owned",
      Bot,
      `${fi(rp((d) => d.kitsOwned))} / ${fi(RWF_KITS_TOTAL)}`,
      acc,
    ),
    kpi(
      "Mob Arena",
      Trophy,
      `${fi(ap((d) => d.runs))} runs`,
      `${fi(ap((d) => d.victories))} victories · ${fi(ap((d) => d.vaultsClaimed))} vaults`,
    ),
  ];
}

function buildRwfCareer(
  g: PlayerGameplayCard | null,
  rwf: PlayerRwfDetail | null,
): KvPair[] {
  const gp = (fn: (d: PlayerGameplayCard) => number) => pickNum(g, fn);
  const rp = (fn: (d: PlayerRwfDetail) => number) => pickNum(rwf, fn);
  const shots = rp((d) => d.shotsFired);
  const acc =
    shots > 0 ? formatPercent((rp((d) => d.shotsHit) / shots) * 100, 1) : "—";
  const kda = slash(
    gp((d) => d.rwfKills),
    gp((d) => d.rwfDeaths),
    rp((d) => d.assists),
  );
  const streaks = slash(
    rp((d) => d.winStreak),
    rp((d) => d.bestWinStreak),
  );
  const objs = slash(
    rp((d) => d.arms),
    rp((d) => d.defuses),
    rp((d) => d.explosions),
  );
  return [
    kv(
      "Wins / Losses",
      `${fi(gp((d) => d.rwfWins))}W / ${fi(gp((d) => d.rwfLosses))}L`,
    ),
    kv("K / D / A", kda, true),
    kv("Win Streak", streaks, true),
    kv("Best Killstreak", fi(rp((d) => d.bestKillstreak)), true),
    kv("Arms / Defuses / Expl.", objs, true),
    kv("Accuracy", acc, true),
    kv("Damage Dealt", fi(rp((d) => d.damageDealt)), true),
    kv("RWF Credits", formatCredits(gp((d) => d.rwfCredits))),
  ];
}

function buildMinigameRows(minigames: PlayerMinigamesCard) {
  const kitStats = minigames.rwfDetail?.kitStats ?? [];
  const topBonds = minigames.rwfDetail?.topBonds ?? [];
  const survivalProgress = minigames.arenaDetail?.survivalProgress ?? [];
  return {
    kitRows: [...kitStats]
      .sort((a, b) => b.matches - a.matches || b.kills - a.kills)
      .map((k) =>
        row(k.kit, ft(k.kit), [
          slash(k.wins, k.losses),
          slash(k.kills, k.deaths, k.assists),
          fi(k.bestStreak),
          formatDurationMs(k.timeMs),
        ]),
      ),
    bondRows: [...topBonds]
      .sort((a, b) => b.points - a.points || b.level - a.level)
      .map((b) =>
        row(b.personalityId, b.botName, [
          `Lv ${fi(b.level)} (${fi(b.points)} pts)`,
          slash(b.winsTogether, b.matchesTogether),
          fi(b.matchesAgainst),
          fi(b.clutchSaves),
        ]),
      ),
    matchRows: minigames.recentRwfMatches
      .slice(0, 15)
      .map((m) =>
        row(m.matchId, ft(m.mapId), [
          winPill(
            m.outcome.toLowerCase() === "win",
            `${ft(m.outcome)} · ${ft(m.team)}`,
          ),
          m.kit === null ? "—" : ft(m.kit),
          slash(m.kills, m.deaths, m.assists),
          `${fi(m.arms)}A / ${fi(m.defuses)}D`,
          formatDurationMs(m.durationMs),
          formatRelativeTime(m.endedAt),
        ]),
      ),
    survivalRows: survivalProgress.map((e) =>
      row(e.arenaId, formatArenaLabel(e.arenaId), [
        fi(e.runs),
        fi(e.xp),
        e.bestEvent === null ? "—" : ft(e.bestEvent),
      ]),
    ),
    runRows: minigames.recentArenaRuns
      .slice(0, 12)
      .map((r) =>
        row(r.runId, formatArenaLabel(r.arenaId), [
          winPill(r.victory, `${ft(r.mode)}${r.victory ? " · Victory" : ""}`),
          `${fi(r.wavesCleared)}${r.ominousTier > 0 ? ` (Ominous ${fi(r.ominousTier)})` : ""}`,
          r.arenaClass === null ? "—" : ft(r.arenaClass),
          slash(r.kills, r.deaths),
          `${fi(r.crystalsEarned)} cr · ${fi(r.vaultsClaimed)}v`,
          formatRelativeTime(r.endedAt),
        ]),
      ),
  };
}

export function PlayerMinigamesPanel({
  gameplay,
  minigames,
}: {
  readonly gameplay: PlayerGameplayCard | null;
  readonly minigames: PlayerMinigamesCard;
}) {
  const { rwfDetail, arenaDetail } = minigames;
  const { kitRows, bondRows, matchRows, survivalRows, runRows } =
    buildMinigameRows(minigames);
  const favClass = arenaDetail?.favoriteClass ?? null;
  const bestWaves: KvPair[] = [
    ...(favClass === null ? [] : [kv("Favorite Class", ft(favClass))]),
    ...Object.entries(gameplay?.arenaBestWaves ?? {})
      .sort((a, b) => b[1] - a[1])
      .map(([a, w]) => kv(formatArenaLabel(a), `Wave ${fi(w)}`)),
  ];
  const emptyWaves = bestWaves.length === 0;
  const rwfTime =
    rwfDetail === null
      ? undefined
      : `Time played: ${formatDurationMs(rwfDetail.timeMs)}`;
  const matchHeaders = "Map|Outcome|Kit|#K / D / A|#Obj|+Duration|+When".split(
    "|",
  );
  const runHeaders = "Arena|Mode|+Waves|Class|#K / D|#Rewards|+When".split("|");

  return (
    <div className="stack-lg">
      <KpiGrid
        ariaLabel="Minigames summary metrics"
        items={buildRwfKpis(gameplay, rwfDetail, arenaDetail)}
      />
      <KvPanel
        title="Search & Destroy Career"
        subtitle={rwfTime}
        items={buildRwfCareer(gameplay, rwfDetail)}
      />
      <div className="grid-2">
        <TablePanel
          title="Search & Destroy Kit Stats"
          subtitle={`${fi(kitRows.length)} kits played`}
          emptyText="No Search & Destroy kit stats yet."
          headers={["Kit", "#W / L", "#K / D / A", "+Streak", "+Time"]}
          rows={kitRows}
        />
        <TablePanel
          title="Top Allied & Nemesis RWF Bots"
          subtitle={`${fi(bondRows.length)} bot bonds`}
          emptyText="No RWF bot bonds recorded yet."
          headers={["Bot", "#Bond", "#Allied (W/M)", "+Nemesis", "+Clutches"]}
          rows={bondRows}
        />
      </div>
      <TablePanel
        title="Recent Search & Destroy Matches"
        subtitle={`Latest ${fi(matchRows.length)} matches`}
        emptyText="No recent Search & Destroy matches recorded."
        compact={false}
        headers={matchHeaders}
        rows={matchRows}
      />
      <div className="grid-2">
        <KvPanel
          title="Mob Arena Best Waves"
          subtitle={emptyWaves ? "No Mob Arena records yet" : undefined}
          items={emptyWaves ? [kv("Best Waves", "None recorded")] : bestWaves}
        />
        <TablePanel
          title="Survival Arena Progress"
          subtitle={`${fi(survivalRows.length)} arenas`}
          emptyText="No Survival Arena progress recorded yet."
          headers={["Arena", "+Runs", "+XP", "Best Event"]}
          rows={survivalRows}
        />
      </div>
      <TablePanel
        title="Recent Arena Runs"
        subtitle={`Latest ${fi(runRows.length)} runs`}
        emptyText="No recent arena runs recorded."
        compact={false}
        headers={runHeaders}
        rows={runRows}
      />
    </div>
  );
}
