import type { Meta, StoryObj } from "@storybook/react-vite";
import { Chip } from "#src/components/surfaces/chip.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { WarningBanner } from "./warning-banner.tsx";

const meta = {
  title: "Domain/WarningBanner",
  component: WarningBanner,
  tags: ["autodocs"],
  args: {
    title: "Scout can't post in #clash-night",
    detail: "3 posts failed. It needs the Send Messages permission.",
    action: <Chip variant="go">Try again</Chip>,
  },
} satisfies Meta<typeof WarningBanner>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const TitleOnly: Story = {
  args: { detail: undefined, action: undefined },
} satisfies Story;

export const LongName: Story = {
  args: {
    title:
      "Scout can't post in #a-channel-with-a-name-that-goes-on-and-on-past-the-edge",
  },
};

export const DisabledAction: Story = {
  args: { action: <Chip disabled>Trying again</Chip> },
};

export const Phone: Story = { decorators: [phoneFrame] };
