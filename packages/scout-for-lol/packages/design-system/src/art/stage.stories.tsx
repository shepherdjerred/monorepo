import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { Chip } from "#src/components/surfaces/chip.tsx";
import {
  crowd,
  friends,
  lastTen,
  places,
  rarelyPlaying,
  server,
  visitors,
} from "./art.fixtures.ts";
import { GamesRing, PeopleRings } from "./rings.tsx";
import { ContourMap } from "./land.tsx";
import { QuietRings, SkyOverLand, StarTrails } from "./sky.tsx";
import { ArtFigure, ArtStage } from "./stage.tsx";

const meta = {
  title: "Art/ArtStage",
  component: ArtStage,
  tags: ["autodocs"],
  args: { art: null, children: null },
  parameters: { controls: { disable: true } },
  decorators: [(story) => <div style={{ maxWidth: "66.5rem" }}>{story()}</div>],
} satisfies Meta<typeof ArtStage>;

export default meta;

type Story = StoryObj<typeof meta>;

function Words({
  title,
  lead,
  actions,
  moment = false,
}: {
  title: string;
  lead?: string;
  actions: readonly string[];
  moment?: boolean;
}) {
  return (
    <>
      <h2
        style={{
          margin: 0,
          fontSize: moment ? "2.375rem" : "clamp(2.375rem, 5vw, 3.625rem)",
          lineHeight: 1.05,
          textWrap: "balance",
        }}
      >
        {title}
      </h2>
      {lead === undefined ? null : (
        <p
          style={{
            margin: "0.75rem 0 0",
            fontFamily: moment ? undefined : "var(--scout-font-display)",
            fontSize: moment ? "0.9375rem" : "1.75rem",
            lineHeight: 1.25,
            textWrap: "balance",
          }}
        >
          {lead}
        </p>
      )}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: moment ? "center" : undefined,
          gap: "0.5rem",
          marginTop: "1.125rem",
        }}
      >
        {actions.map((action, index) => (
          <Chip key={action} aria-pressed={index === 0 ? true : undefined}>
            {action}
          </Chip>
        ))}
      </div>
    </>
  );
}

function Moment({
  art,
  ...words
}: {
  art: ReactNode;
  title: string;
  lead?: string;
  actions: readonly string[];
}) {
  return (
    <ArtStage align="centre" art={art}>
      <Words {...words} moment />
    </ArtStage>
  );
}

export const FrontPage: Story = {
  args: {
    style: { minHeight: "27.5rem" },
    art: <SkyOverLand people={visitors} />,
    children: (
      <Words
        title="Your friends' League games, together."
        lead="Who's playing, who's climbing, who just got a pentakill."
        actions={["Get started", "Add to Discord"]}
      />
    ),
  },
};

export const Home: Story = {
  args: {
    art: (
      <StarTrails
        seed="home"
        centre={<GamesRing results={lastTen} you size="fill" />}
      />
    ),
    children: (
      <Words
        title="You won 7 of your last 10"
        lead="Gold II, 64 LP. Up 38 this week."
        actions={["Your profile", "Last game"]}
      />
    ),
  },
};

/** One game against a hundred: your trail still shows beside the ring. */
export const HomeRarelyPlaying: Story = {
  args: {
    art: (
      <StarTrails
        seed="home"
        people={rarelyPlaying}
        centre={<GamesRing results={lastTen} size="fill" />}
      />
    ),
    children: (
      <Words
        title="You played once this week"
        lead="RiverQuartz played 100."
        actions={["Your profile", "Last game"]}
      />
    ),
  },
};

export const Friends: Story = {
  args: {
    art: <StarTrails seed="friends" people={friends} />,
    children: (
      <Words
        title="4 friends"
        lead="RiverQuartz is in a game."
        actions={["Invite with a link", "Find a player"]}
      />
    ),
  },
};

export const FriendsEmpty: Story = {
  args: {
    art: <StarTrails seed="friends" />,
    children: <Words title="No friends yet" actions={["Invite with a link"]} />,
  },
};

export const Server: Story = {
  args: {
    art: (
      <ArtFigure>
        <PeopleRings people={server} />
      </ArtFigure>
    ),
    children: (
      <Words
        title="Rift Study Group"
        lead="RiverQuartz played the most this week, 31 games."
        actions={["See the ladder", "Manage server"]}
      />
    ),
  },
};

export const ServerLarge: Story = {
  args: {
    art: (
      <ArtFigure>
        <PeopleRings people={crowd(60)} />
      </ArtFigure>
    ),
    children: (
      <Words
        title="The Very Long Named Midwinter Study Group"
        lead="Scout follows 60 players in 12 channels."
        actions={["Add a player", "New report", "New competition"]}
      />
    ),
  },
};

export const WhatsNew: Story = {
  args: {
    art: <ContourMap places={places} />,
    children: <Words title="What's new" actions={[]} />,
  },
};

export const Explore: Story = {
  render: () => (
    <Moment
      art={<ContourMap places={places} layout="centre" />}
      title="What do you want to know?"
      actions={["Who dies the most?", "Our best five", "My worst lane"]}
    />
  ),
};

/** As wide as a panel on a 390px phone: the contours stay in view. */
export const ExplorePhone: Story = {
  ...Explore,
  decorators: [
    (story) => <div style={{ maxWidth: "22.375rem" }}>{story()}</div>,
  ],
};

export const Moments: Story = {
  render: () => (
    <div style={{ display: "grid", gap: "1.75rem" }}>
      <Moment
        art={<QuietRings />}
        title="Nobody's playing"
        lead="Last game 3 hours ago"
        actions={["See the last game"]}
      />
      <Moment
        art={<ContourMap layout="centre" />}
        title="No player called Nrothstar"
        actions={["Try Northstar", "Clear"]}
      />
      <Moment
        art={
          <StarTrails
            layout="centre"
            wins={3}
            people={[{ id: "quillon", value: 3 }]}
          />
        }
        title="Quillon did it"
        lead="3 wins as Yasuo, with a day to spare"
        actions={["See the games", "Dare Quillon again"]}
      />
      <Moment
        art={
          <StarTrails
            layout="centre"
            wins={3}
            people={[{ id: "northstar", value: 3, you: true }]}
          />
        }
        title="You did it"
        lead="3 wins as Thresh, with a day to spare"
        actions={["See the games"]}
      />
    </div>
  ),
};

export const WordsAtTheEnd: Story = {
  args: {
    align: "end",
    art: (
      <StarTrails
        seed="home"
        people={friends}
        centre={<GamesRing results={lastTen} you size="fill" />}
      />
    ),
    children: (
      <Words title="You won 7 of your last 10" actions={["Your profile"]} />
    ),
  },
};
