import { ScoutEmblem } from "@scout-for-lol/design-system/brand";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { ChampionFace } from "@scout-for-lol/design-system/domain/profile/champion-face";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import type { ReactNode } from "react";
import {
  EXAMPLE_CHANNELS,
  EXAMPLE_FRIENDS,
  EXAMPLE_SERVERS,
} from "#src/data/home-example.ts";
import {
  APP_LOGIN_URL,
  GET_STARTED_CLICK_EVENT,
} from "#src/lib/marketing-constants.ts";

/** A choice as the dashboard would show it; a picture, not a control. */
function Choices({ names }: { names: readonly string[] }) {
  return (
    <div className="public-actions">
      {names.map((name, index) => (
        <span
          key={name}
          className={`scout-chip start-choice${index === 0 ? " scout-chip--go" : ""}`}
        >
          {name}
        </span>
      ))}
    </div>
  );
}

function Step({
  number,
  title,
  text,
  children,
}: {
  number: number;
  title: string;
  text: string;
  children: ReactNode;
}) {
  return (
    <Panel asChild>
      <li>
        <span className="start-number" aria-hidden="true">
          {number}
        </span>
        <h2 className="public-heading">{title}</h2>
        <p className="public-quiet">{text}</p>
        {children}
      </li>
    </Panel>
  );
}

export function GettingStarted() {
  return (
    <>
      <PageTitle
        className="start-title"
        align="center"
        title="Three steps to your first post"
        actions={
          <div className="public-actions public-actions--large">
            <Chip
              variant="go"
              href={APP_LOGIN_URL}
              data-scout-conversion={GET_STARTED_CLICK_EVENT}
              data-scout-cta-location="getting-started"
            >
              Add to Discord
            </Chip>
          </div>
        }
      />
      <ol className="start-steps">
        <Step
          number={1}
          title="Add Scout"
          text="Sign in with Discord and pick a server you manage."
        >
          <Choices names={EXAMPLE_SERVERS} />
        </Step>
        <Step
          number={2}
          title="Pick your friends"
          text="Enter a Riot ID and region. Scout suggests who else to add from recent games."
        >
          <ul className="start-friends">
            {EXAMPLE_FRIENDS.map((name) => (
              <li key={name} className="start-friend">
                <PersonInitial name={name} />
                {name}
              </li>
            ))}
          </ul>
        </Step>
        <Step
          number={3}
          title="Choose a channel"
          text="Games post there from now on."
        >
          <Choices names={EXAMPLE_CHANNELS} />
        </Step>
      </ol>
      <Panel className="start-post">
        <span className="start-post__avatar">
          <ScoutEmblem width={28} height={28} aria-hidden="true" />
        </span>
        <div className="start-post__message">
          <p className="start-post__who">
            <b>Scout</b> <span>in #match-reports</span>
          </p>
          <div className="start-post__embed">
            <ChampionFace champion="Thresh" alt="" />
            <p>
              <b>Marrow is in a game</b>
              <span className="news-date">Thresh, Ranked Solo</span>
            </p>
          </div>
        </div>
      </Panel>
    </>
  );
}
