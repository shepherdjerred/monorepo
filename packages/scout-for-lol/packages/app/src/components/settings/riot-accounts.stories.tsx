import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { LeaguePuuidSchema } from "@scout-for-lol/data";
import {
  RiotAccountsSettings,
  type VerifiedRiotAccount,
} from "./riot-accounts.tsx";

const account = {
  puuid: LeaguePuuidSchema.parse("Q".repeat(78)),
  gameName: "Northstar",
  tagLine: "NA1",
  verifiedAt: "2026-11-07T12:00:00.000Z",
  matchNotificationsEnabled: true,
};
const meta = {
  title: "Settings/League accounts",
  component: RiotAccountsSettings,
  decorators: [
    (renderStory) => (
      <div className="scout-friendly mx-auto grid max-w-3xl gap-7 px-4 py-5 sm:px-8">
        {renderStory()}
      </div>
    ),
  ],
  args: {
    username: "northstar",
    data: {
      accounts: [account],
      linkingEnabled: true,
      linkingConfigured: true,
    },
    linking: false,
    savingPuuid: null,
    notice: null,
    error: null,
    onLink: fn<() => void>(),
    onSetEnabled:
      fn<(account: VerifiedRiotAccount, enabled: boolean) => void>(),
  },
} satisfies Meta<typeof RiotAccountsSettings>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Verified: Story = {};
export const MultipleAccounts: Story = {
  args: {
    data: {
      ...meta.args.data,
      accounts: [
        account,
        {
          ...account,
          puuid: LeaguePuuidSchema.parse("R".repeat(78)),
          gameName: "Stargazer",
          matchNotificationsEnabled: false,
        },
      ],
    },
  },
};
export const NotificationsOff: Story = {
  args: {
    notice: "Match notifications off.",
    data: {
      ...meta.args.data,
      accounts: [{ ...account, matchNotificationsEnabled: false }],
    },
  },
};
export const Empty: Story = {
  args: { data: { ...meta.args.data, accounts: [] } },
};
export const NotConfigured: Story = {
  args: {
    data: {
      ...meta.args.data,
      linkingEnabled: false,
      linkingConfigured: false,
    },
  },
};
export const Conflict: Story = {
  args: {
    error: "This Riot account is linked to another Discord account.",
  },
};
