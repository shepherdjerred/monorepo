import { useMemo, type ReactNode } from "react";
import { Skull, Swords, Trophy, Users } from "lucide-react";
import type { WeaponStat } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  PvpOverviewResponseSchema,
  type BossSlayerRow,
  type HighestMobKillRow,
  type MobCombatRow,
  type PvpLeaderRow,
  type PvpOverviewResponse,
  type SurvivalStreakRow,
} from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/client/api.ts";
import {
  formatCount,
  formatDecimal,
  formatHours,
  formatInt,
  formatPercent,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/client/format.ts";
import type { ColumnAccessor } from "@shepherdjerred/storm-stats/client/sort.ts";
import {
  PlayerRowHeader,
  renderQueryGate,
} from "@shepherdjerred/storm-stats/client/components/brand.tsx";
import { ShareBreakdownPanel } from "@shepherdjerred/storm-stats/client/components/charts-matrix.tsx";
import { CombatFeedTable } from "@shepherdjerred/storm-stats/client/components/combat-feed-table.tsx";
import {
  kpi,
  KpiGrid,
} from "@shepherdjerred/storm-stats/client/views/player-profile-panels.tsx";
import {
  ResponsiveTable,
  SortableTh,
  useClientTableSort,
} from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";

type LeaderboardColumn<Row> = {
  readonly key: string;
  readonly label: string;
  readonly numeric?: boolean;
  readonly cellClassName?: string;
  readonly getValue?: (row: Row) => number;
  readonly render: (row: Row) => ReactNode;
};

function numCol<Row>(
  key: string,
  label: string,
  getValue: (row: Row) => number,
  render?: (row: Row) => ReactNode,
): LeaderboardColumn<Row> {
  return {
    key,
    label,
    numeric: true,
    getValue,
    render: render ?? ((row) => formatInt(getValue(row))),
  };
}

const WARRIOR_COLUMNS: readonly LeaderboardColumn<PvpLeaderRow>[] = [
  numCol(
    "kills",
    "PvP Kills",
    (r) => r.kills,
    (r) => <strong>{formatInt(r.kills)}</strong>,
  ),
  numCol("deaths", "PvP Deaths", (r) => r.deaths),
  {
    ...numCol(
      "kdr",
      "K/D Ratio",
      (r) => r.kdr,
      (r) => formatDecimal(r.kdr, 2),
    ),
    cellClassName: "num-col mono",
  },
  {
    key: "topWeapon",
    label: "Top Weapon",
    cellClassName: "mono",
    render: (r) =>
      r.topWeapon === null ? "—" : formatTitleIdentifier(r.topWeapon),
  },
  numCol("mobKills", "Mob Kills", (r) => r.mobKills),
];

const HIGHEST_MOB_COLUMNS: readonly LeaderboardColumn<HighestMobKillRow>[] = [
  numCol(
    "highestMobLevel",
    "Highest Level",
    (r) => r.highestMobLevel,
    (r) => <strong>Lv {formatInt(r.highestMobLevel)}</strong>,
  ),
  numCol("mobKills", "Mob Kills", (r) => r.mobKills),
];

const STREAK_COLUMNS: readonly LeaderboardColumn<SurvivalStreakRow>[] = [
  numCol(
    "hoursSurvived",
    "Hours Survived",
    (r) => r.hoursSurvived,
    (r) => <strong>{formatHours(r.hoursSurvived)}</strong>,
  ),
];

const BOSS_COLUMNS: readonly LeaderboardColumn<BossSlayerRow>[] = [
  numCol("enderDragon", "Ender Dragon", (r) => r.enderDragon),
  numCol("wither", "Wither", (r) => r.wither),
  numCol("warden", "Warden", (r) => r.warden),
  numCol("elderGuardian", "Elder Guardian", (r) => r.elderGuardian),
  numCol(
    "totalBosses",
    "Total",
    (r) => r.totalBosses,
    (r) => <strong>{formatInt(r.totalBosses)}</strong>,
  ),
];

const MOB_ACCESSORS: Readonly<
  Record<
    "mobType" | "killedByPlayers" | "killedPlayers",
    ColumnAccessor<MobCombatRow>
  >
> = {
  mobType: { kind: "text", getValue: (row) => row.mobType },
  killedByPlayers: { kind: "number", getValue: (row) => row.killedByPlayers },
  killedPlayers: { kind: "number", getValue: (row) => row.killedPlayers },
};

const WEAPON_ACCESSORS: Readonly<
  Record<"weapon" | "kills" | "sharePercent", ColumnAccessor<WeaponStat>>
> = {
  weapon: { kind: "text", getValue: (row) => row.weapon },
  kills: { kind: "number", getValue: (row) => row.kills },
  sharePercent: { kind: "number", getValue: (row) => row.sharePercent },
};

export function PvpView() {
  const query = useApiQuery("/api/v1/pvp", PvpOverviewResponseSchema);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div>
          <h1 id="page-heading" tabIndex={-1}>
            PvP &amp; PvE Combat
          </h1>
          <p className="page-subtitle">
            Survival PvP &amp; PvE combat leaderboards, deadliest weapons, mob
            encounters, boss slayers, and the latest 40 combat events.
          </p>
        </div>
      </div>

      {renderQueryGate(query, "Loading combat telemetry…", (data) => (
        <PvpContent data={data} />
      ))}
    </div>
  );
}

function PvpContent({ data }: { readonly data: PvpOverviewResponse }) {
  const { kpis } = data;
  const deadliestWeapon =
    kpis.deadliestWeapon === null
      ? "—"
      : formatTitleIdentifier(kpis.deadliestWeapon);
  const deadliestMob =
    kpis.deadliestMob === null ? "—" : formatTitleIdentifier(kpis.deadliestMob);

  return (
    <div className="stack-lg">
      <KpiGrid
        ariaLabel="Combat summary metrics"
        items={[
          kpi(
            "Total PvP Kills",
            Swords,
            formatInt(kpis.totalPvpKills),
            <>
              Deadliest weapon: <strong>{deadliestWeapon}</strong>
            </>,
          ),
          kpi(
            "Total Mob Kills",
            Trophy,
            formatInt(kpis.totalMobKills),
            "Hostile & boss mobs defeated",
          ),
          kpi(
            "Total Player Deaths",
            Skull,
            formatInt(kpis.totalPlayerDeaths),
            <>
              Deadliest mob: <strong>{deadliestMob}</strong>
            </>,
          ),
          kpi(
            "Unique Combatants",
            Users,
            formatInt(kpis.uniqueCombatants),
            "Players with recorded combat events",
          ),
        ]}
      />

      <PlayerLeaderboardPanel
        title="Top Combatants"
        subtitle="Click any column header to sort combatants"
        caption="Top combatants leaderboard"
        emptyText="No combatants recorded yet."
        playerLabel="Combatant"
        rows={data.topWarriors}
        initialColumn="kills"
        columns={WARRIOR_COLUMNS}
      />

      <div className="grid-2">
        <WeaponsSection weapons={data.topWeapons} />
        <MobBreakdownSection mobs={data.mobBreakdown} />
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2>Recent Kills &amp; Combat Feed</h2>
          <span className="panel-subtitle">
            Latest {formatCount(data.recentKills.length, "combat event")} across
            The Storm
          </span>
        </div>
        <CombatFeedTable
          rows={data.recentKills}
          caption="Recent PvP and PvE combat events"
        />
      </div>

      <div className="grid-2">
        <PlayerLeaderboardPanel
          title="Levelled Mob Slayers (Lv 1–50)"
          subtitle="Highest levelled mob defeated"
          caption="Levelled mob slayers leaderboard"
          emptyText="No levelled mob kills recorded yet."
          rows={data.highestMobKills}
          initialColumn="highestMobLevel"
          columns={HIGHEST_MOB_COLUMNS}
          compact
        />
        <PlayerLeaderboardPanel
          title="Longest Survival Streaks"
          subtitle="Active time since last death"
          caption="Longest survival streaks leaderboard"
          emptyText="No survival streak data recorded yet."
          rows={data.survivalStreaks}
          initialColumn="hoursSurvived"
          columns={STREAK_COLUMNS}
          compact
        />
      </div>

      <PlayerLeaderboardPanel
        title="Boss Slayers"
        subtitle="Ender Dragon, Wither, Warden & Elder Guardian defeats"
        caption="Boss slayers leaderboard"
        emptyText="No boss kills recorded yet."
        rows={data.bossSlayers}
        initialColumn="totalBosses"
        columns={BOSS_COLUMNS}
      />
    </div>
  );
}

function PlayerLeaderboardPanel<
  Row extends { readonly uuid: string; readonly name: string },
>({
  title,
  subtitle,
  caption,
  emptyText,
  playerLabel = "Player",
  rows,
  initialColumn,
  columns,
  compact = false,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly caption: string;
  readonly emptyText: string;
  readonly playerLabel?: string;
  readonly rows: readonly Row[];
  readonly initialColumn: string;
  readonly columns: readonly LeaderboardColumn<Row>[];
  readonly compact?: boolean;
}) {
  const { accessors, labels } = useMemo(() => {
    const acc: Record<string, ColumnAccessor<Row>> = {
      name: { kind: "text", getValue: (row) => row.name },
    };
    const lbl: Record<string, string> = { name: playerLabel };
    for (const col of columns) {
      if (col.getValue !== undefined) {
        acc[col.key] = { kind: "number", getValue: col.getValue };
        lbl[col.key] = col.label;
      }
    }
    return { accessors: acc, labels: lbl };
  }, [columns, playerLabel]);

  const { sortedRows, headerProps } = useClientTableSort({
    rows,
    initial: { column: initialColumn, direction: "descending" },
    accessors,
    labels,
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>{title}</h2>
        <span className="panel-subtitle">{subtitle}</span>
      </div>
      {sortedRows.length === 0 ? (
        <p className="panel-subtitle">{emptyText}</p>
      ) : (
        <ResponsiveTable caption={caption} compact={compact}>
          <thead>
            <tr>
              <SortableTh label={playerLabel} {...headerProps("name")} />
              {columns.map((col) =>
                col.getValue === undefined ? (
                  <th key={col.key} scope="col">
                    {col.label}
                  </th>
                ) : (
                  <SortableTh
                    key={col.key}
                    label={col.label}
                    numeric={col.numeric}
                    {...headerProps(col.key)}
                  />
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => (
              <tr key={row.uuid}>
                <PlayerRowHeader uuid={row.uuid} name={row.name} />
                {columns.map((col) => (
                  <td
                    key={col.key}
                    data-label={col.label}
                    className={
                      col.cellClassName ??
                      (col.numeric === true ? "num-col" : undefined)
                    }
                  >
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}

function WeaponsSection({
  weapons,
}: {
  readonly weapons: readonly WeaponStat[];
}) {
  const { sortedRows, headerProps } = useClientTableSort({
    rows: weapons,
    initial: { column: "kills", direction: "descending" },
    accessors: WEAPON_ACCESSORS,
    labels: { weapon: "Weapon", kills: "Kills", sharePercent: "Share" },
  });

  return (
    <div className="stack-lg">
      <ShareBreakdownPanel
        title="Top Weapons Share"
        subtitle="Share of player combat kills"
        items={weapons.slice(0, 6).map((item) => ({
          key: item.weapon,
          label: formatTitleIdentifier(item.weapon),
          sharePercent: item.sharePercent,
          detail: formatCount(item.kills, "kill"),
        }))}
      />

      {sortedRows.length > 0 ? (
        <ResponsiveTable caption="Top combat weapons breakdown" compact>
          <thead>
            <tr>
              <SortableTh label="Weapon" {...headerProps("weapon")} />
              <SortableTh label="Kills" numeric {...headerProps("kills")} />
              <SortableTh
                label="Share"
                numeric
                {...headerProps("sharePercent")}
              />
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((item) => (
              <tr key={item.weapon}>
                <th scope="row">{formatTitleIdentifier(item.weapon)}</th>
                <td data-label="Kills" className="num-col">
                  {formatInt(item.kills)}
                </td>
                <td data-label="Share" className="num-col">
                  {formatPercent(item.sharePercent, 1)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      ) : null}
    </div>
  );
}

function MobBreakdownSection({
  mobs,
}: {
  readonly mobs: readonly MobCombatRow[];
}) {
  const { sortedRows, headerProps } = useClientTableSort({
    rows: mobs,
    initial: { column: "killedByPlayers", direction: "descending" },
    accessors: MOB_ACCESSORS,
    labels: {
      mobType: "Mob Type",
      killedByPlayers: "Slain by Players",
      killedPlayers: "Killed Players",
    },
  });

  return (
    <div className="panel">
      <div className="panel-header">
        <h2>Mob Breakdown</h2>
        <span className="panel-subtitle">
          Mobs slain by players vs player fatalities caused
        </span>
      </div>
      {sortedRows.length === 0 ? (
        <p className="panel-subtitle">No mob combat data recorded yet.</p>
      ) : (
        <ResponsiveTable
          caption="Mob kills and player fatalities by mob type"
          compact
        >
          <thead>
            <tr>
              <SortableTh label="Mob Type" {...headerProps("mobType")} />
              <SortableTh
                label="Slain by Players"
                numeric
                {...headerProps("killedByPlayers")}
              />
              <SortableTh
                label="Killed Players"
                numeric
                {...headerProps("killedPlayers")}
              />
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row) => (
              <tr key={row.mobType}>
                <th scope="row">{formatTitleIdentifier(row.mobType)}</th>
                <td data-label="Slain by Players" className="num-col">
                  <strong>{formatInt(row.killedByPlayers)}</strong>
                </td>
                <td data-label="Killed Players" className="num-col">
                  {row.killedPlayers > 0 ? (
                    <span className="pill pill-danger">
                      {formatInt(row.killedPlayers)}
                    </span>
                  ) : (
                    "0"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    </div>
  );
}
