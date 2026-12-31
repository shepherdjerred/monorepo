import type { Meta, StoryObj } from "@storybook/react-vite";
import { CompassStar } from "./compass-star.tsx";

const meta = {
  title: "Art/CompassStar",
  component: CompassStar,
  tags: ["autodocs"],
} satisfies Meta<typeof CompassStar>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Record: Story = {};

export const Reply: Story = { args: { size: "avatar" } };

export const Working: Story = { args: { size: "avatar", working: true } };

export const WorkingLarge: Story = { args: { size: "feature", working: true } };

export const Quiet: Story = { args: { quiet: true } };
