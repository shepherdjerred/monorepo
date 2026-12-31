import type {
  DiscordChannelId,
  DiscordGuildId,
  PermissionSet,
} from "@scout-for-lol/data";
import type { ReactNode } from "react";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import type { RegionValue } from "#src/lib/regions.ts";

export type ManagedPlayer = RouterOutputs["player"]["getPlayer"];
export type PlayerAccount = ManagedPlayer["accounts"][number];
export type PlayerPosting = ManagedPlayer["subscriptions"][number];
export type PlayerCompetition = ManagedPlayer["competitions"][number];

/** "Name#TAG", or nothing while the Riot ID is still being looked up. */
export function riotIdOf(account: PlayerAccount): string | undefined {
  return account.riotGameName === null
    ? undefined
    : `${account.riotGameName}#${account.riotTagLine ?? ""}`;
}

export type PlayerDialog =
  | { kind: "rename" }
  | { kind: "merge" }
  | { kind: "link" }
  | { kind: "add-account" }
  | { kind: "edit-account"; account: PlayerAccount }
  | { kind: "transfer"; account: { riotId: string; region: RegionValue } }
  | undefined;

export type PlayerWrites = {
  unlinkPending: boolean;
  deleteAccountPending: boolean;
  deletePlayerPending: boolean;
  unlink: () => void;
  deleteAccount: (account: PlayerAccount) => void;
  deletePlayer: () => void;
};

export type PlayerManageProps = {
  guildId: DiscordGuildId;
  alias: string;
  player: ManagedPlayer;
  channels: { id: DiscordChannelId; name: string }[] | undefined;
  perms: PermissionSet;
  writes: PlayerWrites;
  error: string | null;
  setError: (message: string | null) => void;
  /** Says the data on show is old, when it is. */
  stale: ReactNode;
  dialog: PlayerDialog;
  setDialog: (dialog: PlayerDialog) => void;
  onMoveAccount: (account: PlayerAccount) => void;
  refresh: () => void;
  onIdentityChange: (alias: string) => void;
};
