import { BarList, Panel, StatTiles } from "@shepherdjerred/storm-theme/react";
import {
  ADVENTURE_API,
  SpellsResponseSchema,
  type SpellsResponse,
} from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { findSpell } from "@shepherdjerred/storm-stats/shared/next/adventure-content.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { iconFile } from "@shepherdjerred/storm-theme/art";
import { itemArt } from "@shepherdjerred/storm-stats/next/ui/item-art.ts";
import { art } from "./pictures.tsx";

/** The item the spell is held as, or a book for one the theme doesn't draw. */
function spellArt(id: string): string | undefined {
  return itemArt(findSpell(id)?.item ?? "") ?? itemArt("enchanted_book");
}

function Breakdown({ casts, casters, spells, busiest }: SpellsResponse) {
  return (
    <>
      <Panel note="All time">
        <StatTiles
          items={[
            {
              key: "casts",
              value: formatInt(casts),
              label: casts === 1 ? "spell cast" : "spells cast",
              icon: art(itemArt("enchanted_book"), 32),
            },
            {
              key: "spells",
              value: formatInt(spells.length),
              label: spells.length === 1 ? "spell used" : "different spells",
              icon: art(itemArt("experience_bottle"), 32),
            },
            {
              key: "casters",
              value: formatInt(casters),
              label: casters === 1 ? "spellcaster" : "spellcasters",
              icon: art(iconFile("spellcaster"), 32),
            },
          ]}
        />
      </Panel>
      <div className="adventureColumns">
        {spells.length === 0 ? null : (
          <Panel title="Favourite spells" note="All time" variant="minor">
            <BarList
              rows={spells.map(({ spell, casts: count }) => ({
                key: spell,
                label: findSpell(spell)?.name ?? inWords(spell),
                value: count,
                icon: art(spellArt(spell), 16),
              }))}
            />
          </Panel>
        )}
        {busiest.length === 0 ? null : (
          <Panel title="Busiest casters" note="All time" variant="minor">
            <ol className="adventureRows">
              {busiest.map(({ player, casts: count }) => (
                <li key={player.uuid}>
                  <PlayerLink {...player} />
                  <b>{formatInt(count)}</b>
                </li>
              ))}
            </ol>
          </Panel>
        )}
      </div>
    </>
  );
}

export function Spells() {
  const query = useApiQuery(ADVENTURE_API.spells, SpellsResponseSchema);
  return (
    <QueryRegion query={query} label="Loading spells">
      {(spells) =>
        spells.casts === 0 ? (
          <EmptyState>No spells have been cast yet.</EmptyState>
        ) : (
          <Breakdown {...spells} />
        )
      }
    </QueryRegion>
  );
}
