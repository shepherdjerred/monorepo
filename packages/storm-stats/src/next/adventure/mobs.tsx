import type { ReactNode } from "react";
import {
  BarList,
  DataTable,
  type DataColumn,
  Panel,
  StatTiles,
} from "@shepherdjerred/storm-theme/react";
import { iconFile } from "@shepherdjerred/storm-theme/art";
import {
  ADVENTURE_API,
  MobsResponseSchema,
  type BossSlayer,
  type DeathCause,
  type MobsResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { art, mobArt } from "./pictures.tsx";
import { formatWhen } from "./words.ts";

const GLANCE_ROWS = 6;
const DEADLY = "var(--adventure-deadly)";

const CAUSES: Readonly<
  Record<DeathCause, { readonly label: string; readonly item: string }>
> = {
  mobs: { label: "Mobs", item: "bone" },
  players: { label: "Other players", item: "iron_sword" },
  falling: { label: "Falling", item: "feather" },
  fire: { label: "Lava and fire", item: "lava_bucket" },
  void: { label: "The void", item: "ender_pearl" },
  drowning: { label: "Drowning", item: "bucket" },
  other: { label: "Something else", item: "totem_of_undying" },
};

function weaponArt(weapon: string): string | undefined {
  return weapon === "fists" ? iconFile("unarmed") : itemArt(weapon);
}

function MobBars({
  rows,
  color,
}: {
  readonly rows: MobsResponse["most"];
  readonly color?: string;
}): ReactNode {
  return (
    <BarList
      rows={rows.map(({ mob, count }) => ({
        key: mob,
        label: inWords(mob),
        value: count,
        icon: art(mobArt(mob), 16),
        ...(color === undefined ? {} : { color }),
      }))}
    />
  );
}

/** Most slain beside deadliest, each cut to `limit`. */
function MobColumns({
  mobs,
  limit,
  action,
}: {
  readonly mobs: MobsResponse;
  readonly limit?: number;
  readonly action?: ReactNode;
}): ReactNode {
  return (
    <div className="adventureColumns">
      {mobs.most.length === 0 ? null : (
        <Panel
          title={mobs.piglins > 0 ? "Most slain, piglins aside" : "Most slain"}
          variant="minor"
          action={action}
        >
          <MobBars rows={mobs.most.slice(0, limit)} />
        </Panel>
      )}
      {mobs.deadliest.length === 0 ? null : (
        <Panel title="Deadliest to players" variant="minor">
          <MobBars rows={mobs.deadliest.slice(0, limit)} color={DEADLY} />
        </Panel>
      )}
    </div>
  );
}

function useMobs() {
  return useApiQuery(ADVENTURE_API.mobs, MobsResponseSchema);
}

export function MobsGlance() {
  return (
    <QueryRegion query={useMobs()} label="Loading mobs">
      {(mobs) =>
        mobs.most.length + mobs.deadliest.length === 0 ? null : (
          <MobColumns
            mobs={mobs}
            limit={GLANCE_ROWS}
            action={<SiteLink href="/adventure#mobs">All mobs</SiteLink>}
          />
        )
      }
    </QueryRegion>
  );
}

function Totals({ slain, deaths, piglins }: MobsResponse): ReactNode {
  return (
    <Panel>
      <StatTiles
        items={[
          {
            key: "slain",
            value: formatInt(slain),
            label: slain === 1 ? "mob slain" : "mobs slain",
            icon: art(itemArt("iron_sword"), 32),
          },
          ...(piglins === 0
            ? []
            : [
                {
                  key: "piglins",
                  value: formatPercent((piglins / slain) * 100),
                  label: "were zombified piglins",
                  icon: art(mobArt("zombified_piglin"), 32),
                },
              ]),
          {
            key: "deaths",
            value: formatInt(deaths),
            label: deaths === 1 ? "player death" : "player deaths",
            icon: art(itemArt("bone"), 32),
          },
        ]}
      />
    </Panel>
  );
}

const SLAYER_COLUMNS: readonly DataColumn<BossSlayer>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: ({ player }) => <PlayerLink {...player} />,
  },
  {
    key: "dragon",
    header: "Ender dragon",
    align: "end",
    cell: (row) => formatInt(row.dragon),
  },
  {
    key: "wither",
    header: "Wither",
    align: "end",
    cell: (row) => formatInt(row.wither),
  },
  {
    key: "warden",
    header: "Warden",
    align: "end",
    cell: (row) => formatInt(row.warden),
  },
  {
    key: "elder",
    header: "Elder guardian",
    align: "end",
    cell: (row) => formatInt(row.elder),
  },
];

function BossSlayers({
  bosses,
}: {
  readonly bosses: MobsResponse["bosses"];
}): ReactNode {
  return (
    <Panel title="Boss slayers" note="All time" variant="minor">
      <div className="adventureBosses">
        <DataTable
          caption="Boss slayers"
          rows={bosses}
          rowKey={(row) => row.player.uuid}
          columns={SLAYER_COLUMNS}
        />
      </div>
    </Panel>
  );
}

function Causes({ causes, deaths }: MobsResponse): ReactNode {
  return (
    <Panel title="How people die" variant="minor">
      <BarList
        rows={causes.map(({ cause, count }) => ({
          key: cause,
          label: CAUSES[cause].label,
          value: count,
          display: formatPercent((count / deaths) * 100),
          icon: art(itemArt(CAUSES[cause].item), 16),
          color: DEADLY,
        }))}
      />
      <p className="stormMuted">
        Totals for the whole server. It never shows where someone died.
      </p>
    </Panel>
  );
}

function Fights({
  fights,
}: {
  readonly fights: MobsResponse["fights"];
}): ReactNode {
  return (
    <Panel title="Latest fights between players" variant="minor">
      <ul className="adventureRows adventureFights">
        {fights.map(({ id, at, killer, victim, weapon }) => (
          <li key={id} className="adventureFight">
            <PlayerLink {...killer} />
            <span className="stormMuted">beat</span>
            <PlayerLink {...victim} />
            <span className="stormMuted adventureFightHow">
              {inWords(weapon)}, <time dateTime={at}>{formatWhen(at)}</time>
            </span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function Mobs() {
  return (
    <QueryRegion query={useMobs()} label="Loading mobs">
      {(mobs) =>
        mobs.slain + mobs.deaths + mobs.bosses.length === 0 ? (
          <EmptyState>No fights have been recorded yet.</EmptyState>
        ) : (
          <>
            {mobs.slain + mobs.deaths === 0 ? null : <Totals {...mobs} />}
            <MobColumns mobs={mobs} />
            {mobs.bosses.length === 0 ? null : (
              <BossSlayers bosses={mobs.bosses} />
            )}
            {mobs.causes.length === 0 ? null : <Causes {...mobs} />}
            {mobs.weapons.length === 0 ? null : (
              <Panel title="Weapons used against players" variant="minor">
                <BarList
                  rows={mobs.weapons.map(({ weapon, count }) => ({
                    key: weapon,
                    label: inWords(weapon),
                    value: count,
                    icon: art(weaponArt(weapon), 16),
                  }))}
                />
              </Panel>
            )}
            {mobs.fights.length === 0 ? null : <Fights fights={mobs.fights} />}
          </>
        )
      }
    </QueryRegion>
  );
}
