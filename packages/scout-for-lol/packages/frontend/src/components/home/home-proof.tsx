import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ProgressBar } from "@scout-for-lol/design-system/domain/profile/progress-bar";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { EXAMPLE_CLIMB, EXAMPLE_DUOS } from "#src/data/home-example.ts";

export type HomeProofProps = {
  report: { src: string; srcSet: string };
};

function AfterEveryGame({ report }: HomeProofProps) {
  return (
    <Panel asChild>
      <section aria-labelledby="home-report">
        <h2 id="home-report" className="public-heading">
          After every game
        </h2>
        <p className="public-quiet">
          Builds, damage and ranks, posted to your channel.
        </p>
        <img
          className="home-report"
          src={report.src}
          srcSet={report.srcSet}
          sizes="(min-width: 901px) 460px, 100vw"
          width={4864}
          height={3500}
          loading="lazy"
          decoding="async"
          alt="Scout match report with both teams, builds and damage"
        />
      </section>
    </Panel>
  );
}

function BestDuos() {
  return (
    <Panel asChild>
      <section aria-labelledby="home-duos">
        <h2 id="home-duos" className="public-heading">
          Best duos
        </h2>
        <RowList className="home-duos" aria-labelledby="home-duos">
          {EXAMPLE_DUOS.map((duo) => (
            <ProgressBar
              key={duo.names}
              label={duo.names}
              value={duo.winRate}
              max={100}
              valueText={`${String(duo.winRate)}%`}
              you={duo.you === true}
            />
          ))}
        </RowList>
        <h3 className="home-climb__heading">{EXAMPLE_CLIMB.heading}</h3>
        <p className="home-climb__fact">{EXAMPLE_CLIMB.fact}</p>
      </section>
    </Panel>
  );
}

export function HomeProof({ report }: HomeProofProps) {
  return (
    <div className="home-columns">
      <AfterEveryGame report={report} />
      <BestDuos />
    </div>
  );
}
