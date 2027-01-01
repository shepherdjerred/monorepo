import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { StandingsRow } from "@scout-for-lol/design-system/domain/rows/standings-row";
import {
  EXAMPLE_LADDER,
  EXAMPLE_LATELY,
  type ExampleRank,
} from "#src/data/home-example.ts";

type Crests = Readonly<Record<ExampleRank, string>>;

function Lately() {
  return (
    <Panel asChild>
      <section aria-labelledby="home-lately">
        <h2 id="home-lately" className="public-heading">
          Lately
        </h2>
        <RowList className="home-lately" aria-labelledby="home-lately">
          {EXAMPLE_LATELY.map((event) => (
            <SentenceRow
              key={event.name}
              leading={
                event.champion === undefined ? (
                  <PersonInitial name={event.name} />
                ) : (
                  <ChampionFace champion={event.champion} alt="" />
                )
              }
              sentence={
                <>
                  <b>{event.name}</b> {event.did}
                </>
              }
              trailing={event.when}
            />
          ))}
        </RowList>
      </section>
    </Panel>
  );
}

function Ladder({ crests }: { crests: Crests }) {
  return (
    <Panel asChild>
      <section aria-labelledby="home-ladder">
        <h2 id="home-ladder" className="public-heading">
          The ladder
        </h2>
        <RowList ordered className="home-ladder" aria-labelledby="home-ladder">
          {EXAMPLE_LADDER.map((person) => (
            <StandingsRow
              key={person.name}
              name={person.name}
              you={person.you === true}
              value={
                <span className="home-ladder__rank">
                  {person.rank} {person.division}
                  <img
                    src={crests[person.rank]}
                    width={40}
                    height={40}
                    alt=""
                    loading="lazy"
                    decoding="async"
                  />
                </span>
              }
            />
          ))}
        </RowList>
      </section>
    </Panel>
  );
}

export function HomeActivity({ crests }: { crests: Crests }) {
  return (
    <div className="home-columns home-columns--lead">
      <Lately />
      <Ladder crests={crests} />
    </div>
  );
}
