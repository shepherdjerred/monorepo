import type { Meta, StoryObj } from "@storybook/react-vite";
import { Trophy } from "lucide-react";
import { Chip } from "#src/components/surfaces/chip.tsx";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { ChampionFace } from "#src/domain/profile/champion-face.tsx";
import { PersonInitial } from "#src/domain/profile/person-initial.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { RowIcon } from "./row-icon.tsx";
import { RowList } from "./row-list.tsx";
import { SentenceRow } from "./sentence-row.tsx";

const meta = {
  title: "Domain/SentenceRow",
  component: SentenceRow,
  tags: ["autodocs"],
  args: { sentence: <b>Won on Ahri</b> },
  decorators: [
    (story) => <Panel style={{ maxWidth: "40rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof SentenceRow>;

export default meta;

type Story = StoryObj<typeof meta>;

function LatelyRows() {
  return (
    <RowList aria-label="Lately">
      <SentenceRow
        leading={<ChampionFace champion="Ahri" alt="" />}
        sentence={<b>Won on Ahri</b>}
        detail="9 / 2 / 11, an hour ago"
        trailing={<Chip variant="ghost">Review</Chip>}
      />
      <SentenceRow
        leading={<PersonInitial name="RiverQuartz" />}
        sentence={<b>RiverQuartz</b>}
        detail="In a game, Thresh"
        trailing={<Chip variant="ghost">Watch</Chip>}
        href="#river"
      />
      <SentenceRow
        you
        leading={<PersonInitial name="Northstar" you />}
        sentence={<b>Northstar</b>}
        detail="Server owner"
      />
      <SentenceRow
        leading={
          <RowIcon>
            <Trophy size={18} />
          </RowIcon>
        }
        sentence={<b>January climb</b>}
        detail="Ends in 9 days"
        href="#climb"
      />
    </RowList>
  );
}

export const Rows: Story = { render: () => <LatelyRows /> };

export const Feed: Story = {
  render: () => (
    <RowList aria-label="Lately">
      <SentenceRow
        size="s"
        leading={<PersonInitial name="Oakheart" />}
        sentence={
          <>
            <b>Oakheart</b> is on a 6-game win streak
          </>
        }
        trailing="1 hour ago"
      />
      <SentenceRow
        size="s"
        leading={<PersonInitial name="TidalWren" />}
        sentence={
          <>
            <b>TidalWren</b> reached Platinum I
          </>
        }
        trailing="Yesterday"
      />
    </RowList>
  ),
};

export const LongName: Story = {
  args: {
    leading: <PersonInitial name="Aaaa" />,
    sentence: <b>Asummonerwithanamemuchtoolongtofitononelineofanyrowatall</b>,
    detail: "Added by a person with another very long name in October",
    trailing: <Chip>Add</Chip>,
    href: "#long",
  },
};

export const Empty: Story = {
  args: { sentence: "No games yet", detail: undefined },
};

export const DisabledAction: Story = {
  args: {
    detail: "Starts Monday",
    trailing: <Chip disabled>Join</Chip>,
  },
};

export const ErrorDetail: Story = {
  args: {
    sentence: <b>#clash-night</b>,
    detail: "3 posts failed",
    trailing: <Chip variant="go">Try again</Chip>,
  },
};

export const Phone: Story = {
  render: () => <LatelyRows />,
  decorators: [phoneFrame],
};
