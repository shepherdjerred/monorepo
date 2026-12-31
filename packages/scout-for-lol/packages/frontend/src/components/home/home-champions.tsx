import { ChampionPortrait } from "@scout-for-lol/design-system/assets";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";

export type HomeChampion = { id: number; slug: string; name: string };

export type HomeChampionsProps = {
  champions: readonly HomeChampion[];
  /** How many champions have a page. */
  total: number;
};

export function HomeChampions({ champions, total }: HomeChampionsProps) {
  return (
    <Panel variant="open" asChild>
      <section aria-labelledby="home-champions">
        <div className="home-champions__head">
          <h2 id="home-champions" className="public-heading">
            Champions
          </h2>
          <Chip variant="ghost" href="/champions/">
            See all {total}
          </Chip>
        </div>
        <ul className="home-champions">
          {champions.map((champion) => (
            <li key={champion.slug}>
              <a href={`/champions/${champion.slug}/`}>
                <ChampionPortrait champion={champion.id} alt="" />
                <b>{champion.name}</b>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </Panel>
  );
}
