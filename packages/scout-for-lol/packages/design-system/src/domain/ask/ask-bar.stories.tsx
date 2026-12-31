import type { Meta, StoryObj } from "@storybook/react-vite";
import { phoneFrame } from "#src/storybook/phone.tsx";
import { AskBar } from "./ask-bar.tsx";

const meta = {
  title: "Domain/AskBar",
  component: AskBar,
  tags: ["autodocs"],
  args: {
    label: "Ask about your games",
    onSubmit: () => {
      return;
    },
  },
  decorators: [(story) => <div style={{ maxWidth: "47rem" }}>{story()}</div>],
} satisfies Meta<typeof AskBar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const WithSuggestions: Story = {
  args: {
    label: "Ask a question",
    placeholder: "Who should I duo with?",
    suggestions: ["Who dies the most?", "Our best five", "My worst lane"],
    align: "center",
  },
};

export const LongText: Story = {
  args: {
    value:
      "Most Ahri wins with Asummonerwithanamemuchtoolongtofitononeline, ranked only",
    suggestions: [
      "Which of my friends should I queue with when I play Ahri in the middle lane?",
    ],
  },
};

export const Disabled: Story = {
  args: { disabled: true, suggestions: ["Our best five"] },
};

export const ErrorState: Story = {
  args: { error: "Scout could not take the question. Try again." },
};

export const Phone: Story = { ...WithSuggestions, decorators: [phoneFrame] };
