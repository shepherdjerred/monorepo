import { router } from "#src/trpc/trpc.ts";
import {
  guildProcedure,
  guildMutationProcedure,
} from "#src/trpc/guild-permission.ts";
import {
  GuildIdInput,
  PlayerLookupInput,
  RiotAccountInput,
} from "#src/lib/player-admin/shared.ts";
import {
  ListPlayersInput,
  getCurrentLinkedPlayer,
  getPlayer,
  listPlayers,
} from "#src/lib/player-admin/queries.ts";
import {
  AddAccountInput,
  TransferAccountInput,
  UpdateAccountInput,
  addAccount,
  deleteAccount,
  transferAccount,
  updateAccount,
} from "#src/lib/player-admin/account-mutations.ts";
import {
  PlayerMatchHistoryInput,
  PlayerProfileInput,
  getPlayerMatchHistory,
} from "#src/lib/player-profile/queries.ts";
import { getPlayerProfileSummary } from "#src/lib/player-profile/profile-summary.ts";
import { getPlayerRankHistory } from "#src/lib/player-profile/rank-history.ts";
import {
  SuggestTeammatesInputSchema,
  suggestTeammates,
} from "#src/lib/teammates/suggest.ts";
import {
  ExpandSocialGraphInputSchema,
  expandSocialGraph,
} from "#src/lib/teammates/social-graph.ts";
import {
  LinkDiscordInput,
  MergePlayersInput,
  RenamePlayerInput,
  UnlinkDiscordInput,
  deletePlayer,
  linkDiscord,
  mergePlayers,
  renamePlayer,
  unlinkDiscord,
} from "#src/lib/player-admin/player-mutations.ts";

export const playerRouter = router({
  listPlayers: guildProcedure("players", "read")
    .input(ListPlayersInput)
    .query(async ({ ctx, input }) => listPlayers(input, ctx.permissions)),

  getPlayer: guildProcedure("players", "read")
    .input(PlayerLookupInput)
    .query(async ({ ctx, input }) => getPlayer(input, ctx.permissions)),

  // Profile reads reuse players:read rather than introducing a `matches`
  // resource: roles are presets over per-permission grant rows and VIEWER is a
  // hardcoded list, so a new resource would leave every existing viewer grant
  // without it and silently downgrade those grants to "custom".
  profileSummary: guildProcedure("players", "read")
    .input(PlayerProfileInput)
    .query(async ({ input }) => getPlayerProfileSummary(input)),

  rankHistory: guildProcedure("players", "read")
    .input(PlayerLookupInput)
    .query(async ({ input }) => getPlayerRankHistory(input)),

  matchHistory: guildProcedure("players", "read")
    .input(PlayerMatchHistoryInput)
    .query(async ({ input }) => getPlayerMatchHistory(input)),

  // First-time setup helper: frequent teammates for a tracked alias. Gated
  // on subscriptions:create — the same permission the suggestion exists to
  // exercise — so read-only viewers cannot spend the shared Riot budget, and
  // repeat runs share a short server-side cache. Creation still goes through
  // subscription.add.
  suggestTeammates: guildProcedure("subscriptions", "create")
    .input(SuggestTeammatesInputSchema)
    .query(async ({ input }) => suggestTeammates(input)),

  // Multi-hop iterative social graph discovery for Automatic Setup. Uses a
  // mutation because `seenMatchIds` grows across hops and stays in the JSON
  // body rather than URL query params. Gated on subscriptions:create.
  expandSocialGraph: guildMutationProcedure("subscriptions", "create")
    .input(ExpandSocialGraphInputSchema)
    .mutation(async ({ input }) => expandSocialGraph(input)),

  getCurrentLinkedPlayer: guildProcedure("players", "read")
    .input(GuildIdInput)
    .query(async ({ ctx, input }) =>
      getCurrentLinkedPlayer(ctx, input, ctx.permissions),
    ),

  renamePlayer: guildMutationProcedure("players", "update")
    .input(RenamePlayerInput)
    .mutation(async ({ ctx, input }) => renamePlayer(ctx, input)),

  deletePlayer: guildMutationProcedure("players", "delete")
    .input(PlayerLookupInput)
    .mutation(async ({ ctx, input }) => deletePlayer(ctx, input)),

  mergePlayers: guildMutationProcedure("players", "merge")
    .input(MergePlayersInput)
    .mutation(async ({ ctx, input }) => mergePlayers(ctx, input)),

  linkDiscord: guildMutationProcedure("players", "link")
    .input(LinkDiscordInput)
    .mutation(async ({ ctx, input }) => linkDiscord(ctx, input)),

  unlinkDiscord: guildMutationProcedure("players", "link")
    .input(UnlinkDiscordInput)
    .mutation(async ({ ctx, input }) => unlinkDiscord(ctx, input)),

  addAccount: guildMutationProcedure("accounts", "create")
    .input(AddAccountInput)
    .mutation(async ({ ctx, input }) => addAccount(ctx, input)),

  deleteAccount: guildMutationProcedure("accounts", "delete")
    .input(RiotAccountInput)
    .mutation(async ({ ctx, input }) => deleteAccount(ctx, input)),

  transferAccount: guildMutationProcedure("accounts", "transfer")
    .input(TransferAccountInput)
    .mutation(async ({ ctx, input }) => transferAccount(ctx, input)),

  updateAccount: guildMutationProcedure("accounts", "update")
    .input(UpdateAccountInput)
    .mutation(async ({ ctx, input }) => updateAccount(ctx, input)),
});
