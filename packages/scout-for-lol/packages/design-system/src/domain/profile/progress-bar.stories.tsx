import type { Meta, StoryObj } from "@storybook/react-vite";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { ProgressBar } from "./progress-bar.tsx";

const meta = {
  title: "Domain/ProgressBar",
  component: ProgressBar,
  tags: ["autodocs"],
  args: {
    label: "Champions won with",
    value: 61,
    max: 173,
    valueText: "61 of 173",
    you: true,
  },
  decorators: [
    (story) => <Panel style={{ maxWidth: "40rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof ProgressBar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Yours: Story = {};

export const SomeoneElses: Story = {
  args: { label: "Quillon's wins", value: 2, max: 3, you: false },
};

export const LabelHidden: Story = { args: { labelHidden: true } };

export const Empty: Story = { args: { value: 0, valueText: "0 of 173" } };

export const LongName: Story = {
  args: {
    label: "Games as Yasuo by Asummonerwithanamemuchtoolongtofitononeline",
  },
};

export const Phone: Story = { decorators: [phoneFrame] };
