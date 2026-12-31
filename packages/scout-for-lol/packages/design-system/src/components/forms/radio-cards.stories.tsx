import type { Meta, StoryObj } from "@storybook/react-vite";
import { Asterisk, BarChart3, TrendingUp, Trophy } from "lucide-react";
import { useState } from "react";
import { Panel } from "#src/components/surfaces/panel.tsx";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { RadioCards, type RadioCardsProps } from "./radio-cards.tsx";

const options = [
  {
    value: "climb",
    label: "Biggest climb",
    detail: "Most LP gained",
    icon: <TrendingUp size={18} />,
  },
  {
    value: "wins",
    label: "Most wins",
    detail: "Ranked games",
    icon: <Trophy size={18} />,
  },
  {
    value: "rate",
    label: "Best win rate",
    detail: "At least 10 games",
    icon: <BarChart3 size={18} />,
  },
  {
    value: "champion",
    label: "One champion",
    detail: "Most wins on it",
    icon: <Asterisk size={18} />,
  },
];

function Stateful(props: RadioCardsProps<string>) {
  const [value, setValue] = useState(props.value);
  return <RadioCards {...props} value={value} onValueChange={setValue} />;
}

const meta = {
  title: "Components/Forms/RadioCards",
  component: RadioCards<string>,
  tags: ["autodocs"],
  args: {
    legend: "How to win",
    options,
    value: "climb",
    onValueChange: () => {
      return;
    },
  },
  render: (args) => <Stateful {...args} />,
  decorators: [
    (story) => <Panel style={{ maxWidth: "45rem" }}>{story()}</Panel>,
  ],
} satisfies Meta<typeof RadioCards<string>>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = { args: { value: undefined, showLegend: true } };

export const LongName: Story = {
  args: {
    options: [
      {
        value: "a",
        label: "Asummonerwithanamemuchtoolongtofitononeline climbs the most",
        detail:
          "Ranked Solo and Flex games between January 1 and January 31 only",
      },
      { value: "b", label: "Most wins" },
    ],
    value: "a",
  },
};

export const Disabled: Story = { args: { disabled: true } };

export const OneDisabled: Story = {
  args: {
    options: options.map((option) => ({
      ...option,
      disabled: option.value === "champion",
    })),
  },
};

export const ErrorState: Story = {
  args: { value: undefined, required: true, error: "Pick how to win." },
};

export const Phone: Story = { decorators: [phoneFrame] };
