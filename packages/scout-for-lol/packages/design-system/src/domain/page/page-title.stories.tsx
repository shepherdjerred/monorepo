import type { Meta, StoryObj } from "@storybook/react-vite";
import { Chip } from "#src/components/surfaces/chip.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { PageTitle } from "./page-title.tsx";

const meta = {
  title: "Domain/PageTitle",
  component: PageTitle,
  tags: ["autodocs"],
  args: { title: "January climb" },
} satisfies Meta<typeof PageTitle>;

export default meta;

type Story = StoryObj<typeof meta>;

const actions = (
  <>
    <Chip variant="ghost">Edit</Chip>
    <Chip variant="go">Invite someone</Chip>
  </>
);

export const Default: Story = {
  args: {
    back: { label: "Competitions", href: "#competitions" },
    facts: "RiverQuartz leads by 41 LP, with 9 days left.",
    actions,
  },
};

export const HeadingOnly: Story = { args: { title: "Help" } };

export const Centered: Story = {
  args: {
    title: "Three steps to your first post",
    align: "center",
    actions: <Chip variant="go">Add to Discord</Chip>,
  },
};

export const LongName: Story = {
  args: {
    back: {
      label: "The Very Long Named Midnight Scrims And Study Group Server",
      href: "#server",
    },
    title: "Asummonerwithanamemuchtoolongtofitononeline",
    facts: "Posting in 2 channels.",
    actions,
  },
};

export const DisabledAction: Story = {
  args: {
    facts: "Finished on December 31.",
    actions: <Chip disabled>Invite someone</Chip>,
  },
};

export const ErrorFact: Story = {
  args: { facts: "Scout could not post this on Monday.", actions },
};

export const Phone: Story = { ...Default, decorators: [phoneFrame] };
