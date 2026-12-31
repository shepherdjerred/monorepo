import { TimeRing } from "@scout-for-lol/design-system/art";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ServerCompetitionPanel } from "#src/components/server/server-competition-panel.tsx";
import { ServerView } from "#src/components/server/server-view.tsx";
import { serverFixture } from "#src/lib/server/server-fixtures.ts";

const LONG = "Maximilian Featherstonehaugh III";

const competition = (
  <ServerCompetitionPanel
    title="January climb"
    to="/g/1337623164146155593/competitions/1"
    daysLeft={9}
    art={<TimeRing elapsed={22} total={31} />}
  />
);

const page = serverFixture();

const links = [
  {
    to: "/g/1337623164146155593/subscriptions",
    label: "Manage server",
  },
];

const meta = {
  title: "Server/Page",
  component: ServerView,
  parameters: { layout: "fullscreen" },
  args: { page, competition, links },
} satisfies Meta<typeof ServerView>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Server: Story = {};

export const Unranked: Story = {
  args: {
    competition: null,
    page: serverFixture({
      ladder: page.ladder.map((rung) => ({ ...rung, rank: null })),
    }),
  },
};

export const LongNames: Story = {
  args: {
    page: serverFixture({
      guild: { ...page.guild, name: LONG },
      ladder: page.ladder.map((rung) => ({ ...rung, alias: LONG })),
    }),
  },
};
