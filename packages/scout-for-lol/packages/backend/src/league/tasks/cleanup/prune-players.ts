import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import type {
  Player,
  Subscription,
  CompetitionParticipant,
  Account,
} from "#generated/prisma/client/index.js";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import type { Client } from "discord.js";
import { groupBy } from "remeda";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { sendDM } from "#src/discord/utils/dm.ts";
import { createLogger } from "#src/logger.ts";
import configuration from "#src/configuration.ts";
import { queueHallRosterRebaseline } from "#src/progression/hall/roster-change.ts";

const logger = createLogger("cleanup-prune-players");

type PlayerWithRelations = Player & {
  subscriptions: Subscription[];
  competitionParticipants: CompetitionParticipant[];
  accounts: Account[];
};

type PruneResult = {
  totalPlayersPruned: number;
  totalAccountsDeleted: number;
  totalParticipantsDeleted: number;
  totalSnapshotsDeleted: number;
  serverSummaries: {
    serverId: DiscordGuildId;
    playersPruned: number;
    accountsDeleted: number;
    playerDetails: {
      alias: string;
      accountCount: number;
      hadLeftCompetitions: boolean;
      hadPendingInvites: boolean;
    }[];
  }[];
};

/**
 * Send notification to server owner about pruned players
 */
async function notifyServerOwner(
  discordClient: Client | null,
  serverId: DiscordGuildId,
  playerDetails: PruneResult["serverSummaries"][0]["playerDetails"],
): Promise<void> {
  if (!discordClient) {
    logger.info(
      `[PlayerPruning] Discord client not available, skipping notification for server ${serverId}`,
    );
    return;
  }

  try {
    logger.info(
      `[PlayerPruning] Attempting to notify server ${serverId} owner about pruned players`,
    );

    // Discord.js fetch methods throw on error rather than returning null
    const guild = await discordClient.guilds.fetch(serverId);
    const owner = await guild.fetchOwner();

    const playerList = playerDetails
      .map((player) => {
        const reasons = [];
        if (player.hadLeftCompetitions) {
          reasons.push("left competition");
        }
        if (player.hadPendingInvites) {
          reasons.push("pending invite");
        }
        if (reasons.length === 0) {
          reasons.push("no subscriptions");
        }

        const reasonStr = reasons.length > 0 ? ` (${reasons.join(", ")})` : "";
        return `• **${player.alias}** - ${player.accountCount.toString()} account(s)${reasonStr}`;
      })
      .join("\n");

    const totalAccounts = playerDetails.reduce(
      (sum, p) => sum + p.accountCount,
      0,
    );

    const status = await sendDM({
      client: discordClient,
      userId: DiscordAccountIdSchema.parse(owner.id),
      message: `🧹 **Automatic Player Cleanup Report**

Your server had **${playerDetails.length.toString()} player(s)** and **${totalAccounts.toString()} account(s)** automatically removed from Scout for LoL's database because they were no longer being tracked.

**Players Removed:**
${playerList}

**Why were they removed?**
Players are automatically pruned when:
• They have no active subscriptions in any channel
• They are not actively participating (JOINED status) in any competition

**Note:** Players who left competitions or had pending invites but never joined are eligible for cleanup. Players actively participating in competitions are always kept.

If you want to track these players again, add them from the Scout dashboard or use \`/track\` for a simple current-channel subscription.

*This is an automated cleanup to keep the database efficient.*`,
      kind: "prune_notice",
      guildId: DiscordGuildIdSchema.parse(serverId),
      recipientTag: owner.user.tag,
    });

    if (status === "sent") {
      logger.info(
        `[PlayerPruning] ✅ Successfully notified owner of server ${serverId}`,
      );
    } else {
      logger.warn(
        `[PlayerPruning] Owner of server ${serverId} not notified: ${status}`,
      );
    }
  } catch (error) {
    logger.warn(
      `[PlayerPruning] Failed to notify owner of server ${serverId}:`,
      error,
    );
    // Don't throw - notification failure shouldn't break pruning
  }
}

/**
 * Prune players that have no active subscriptions and no active competition participations
 *
 * A player is considered "orphaned" if:
 * - They have no subscriptions
 * - They have no competition participations with status 'JOINED'
 *
 * **Important:** Players who are actively JOINED in competitions are NEVER pruned.
 * However, players who LEFT or were only INVITED (never joined) are considered orphaned.
 *
 * When we prune a player, we also delete:
 * - Their accounts (cascade)
 * - Their competition snapshots (cascade)
 * - Any competition participations with status 'INVITED' or 'LEFT' (cascade)
 */
export async function pruneOrphanedPlayers(
  prismaClient: UnscopedPrismaClient = unscopedPrisma,
  notifyOwners = true,
  discordClient: Client | null = null,
): Promise<PruneResult> {
  const startTime = Date.now();
  logger.info("[PlayerPruning] ============================================");
  logger.info("[PlayerPruning] Starting orphaned player pruning");
  logger.info(`[PlayerPruning] Timestamp: ${new Date().toISOString()}`);
  logger.info(`[PlayerPruning] Notify owners: ${notifyOwners ? "YES" : "NO"}`);
  logger.info("[PlayerPruning] ============================================");

  try {
    // Find all players
    const allPlayers = await prismaClient.player.findMany({
      include: {
        subscriptions: true,
        competitionParticipants: true,
        accounts: true,
      },
    });

    logger.info(
      `[PlayerPruning] 📊 Found ${allPlayers.length.toString()} total players in database`,
    );

    // Filter players that should be pruned
    const orphanedPlayers = allPlayers.filter((player: PlayerWithRelations) => {
      const hasSubscriptions = player.subscriptions.length > 0;
      const hasActiveCompetitions = player.competitionParticipants.some(
        (participant: CompetitionParticipant) =>
          participant.status === "JOINED",
      );

      return !hasSubscriptions && !hasActiveCompetitions;
    });

    logger.info(`[PlayerPruning] 🔍 Analysis complete:`);
    logger.info(
      `[PlayerPruning]   - Orphaned players: ${orphanedPlayers.length.toString()}`,
    );
    logger.info(
      `[PlayerPruning]   - Active players: ${(allPlayers.length - orphanedPlayers.length).toString()}`,
    );

    if (orphanedPlayers.length === 0) {
      logger.info(
        "[PlayerPruning] ✅ No players to prune - database is clean!",
      );
      logger.info(
        "[PlayerPruning] ============================================",
      );
      return {
        totalPlayersPruned: 0,
        totalAccountsDeleted: 0,
        totalParticipantsDeleted: 0,
        totalSnapshotsDeleted: 0,
        serverSummaries: [],
      };
    }

    // Group by server for reporting
    const playersByServer = groupBy(
      orphanedPlayers,
      (player) => player.serverId,
    );
    logger.info(
      `[PlayerPruning] 🌐 Players span ${Object.keys(playersByServer).length.toString()} server(s)`,
    );

    // Log detailed information about each player being pruned
    logger.info(`[PlayerPruning] 📋 Detailed player information:`);
    for (const player of orphanedPlayers) {
      const leftCompetitions = player.competitionParticipants.filter(
        (p) => p.status === "LEFT",
      ).length;
      const pendingInvites = player.competitionParticipants.filter(
        (p) => p.status === "INVITED",
      ).length;

      logger.info(`[PlayerPruning]   ┌─ Player: ${player.alias}`);
      logger.info(`[PlayerPruning]   ├─ ID: ${player.id.toString()}`);
      logger.info(`[PlayerPruning]   ├─ Server: ${player.serverId}`);
      logger.info(
        `[PlayerPruning]   ├─ Accounts: ${player.accounts.length.toString()}`,
      );
      logger.info(
        `[PlayerPruning]   ├─ Left competitions: ${leftCompetitions.toString()}`,
      );
      logger.info(
        `[PlayerPruning]   ├─ Pending invites: ${pendingInvites.toString()}`,
      );
      logger.info(`[PlayerPruning]   ├─ Subscriptions: 0 (none)`);
      logger.info(`[PlayerPruning]   └─ Status: ELIGIBLE FOR PRUNING`);
    }

    // Prepare server summaries
    const serverSummaries = Object.entries(playersByServer).map(
      ([rawServerId, players]) => {
        const serverId = DiscordGuildIdSchema.parse(rawServerId);
        const playerDetails = players.map((player) => ({
          alias: player.alias,
          accountCount: player.accounts.length,
          hadLeftCompetitions: player.competitionParticipants.some(
            (p) => p.status === "LEFT",
          ),
          hadPendingInvites: player.competitionParticipants.some(
            (p) => p.status === "INVITED",
          ),
        }));

        const serverAccountsDeleted = players.reduce(
          (sum, p) => sum + p.accounts.length,
          0,
        );

        return {
          serverId,
          playersPruned: players.length,
          accountsDeleted: serverAccountsDeleted,
          playerDetails,
        };
      },
    );

    // Delete orphaned players and durably queue every affected Hall rebuild in
    // one transaction. A committed roster change must never leave ready Hall
    // cells pointing at an account that no longer exists.
    logger.info(`[PlayerPruning] 🗑️  Starting deletion process...`);
    const playerIds = orphanedPlayers.map(
      (player: PlayerWithRelations) => player.id,
    );
    const deletion = await prismaClient.$transaction(async (tx) => {
      const accountsDeleted = await tx.account.deleteMany({
        where: { playerId: { in: playerIds } },
      });
      const participantsDeleted = await tx.competitionParticipant.deleteMany({
        where: { playerId: { in: playerIds } },
      });
      const snapshotsDeleted = await tx.competitionSnapshot.deleteMany({
        where: { playerId: { in: playerIds } },
      });
      const playersDeleted = await tx.player.deleteMany({
        where: { id: { in: playerIds } },
      });
      for (const summary of serverSummaries) {
        await queueHallRosterRebaseline({
          guildId: summary.serverId,
          actorDiscordId: "system:player-pruning",
          stage: configuration.environment,
          db: tx,
        });
      }
      return {
        accountsDeleted,
        participantsDeleted,
        snapshotsDeleted,
        playersDeleted,
      };
    });
    logger.info(
      `[PlayerPruning]   ✓ Deleted ${deletion.accountsDeleted.count.toString()} accounts`,
    );
    logger.info(
      `[PlayerPruning]   ✓ Deleted ${deletion.participantsDeleted.count.toString()} competition participants`,
    );
    logger.info(
      `[PlayerPruning]   ✓ Deleted ${deletion.snapshotsDeleted.count.toString()} competition snapshots`,
    );
    logger.info(
      `[PlayerPruning]   ✓ Deleted ${deletion.playersDeleted.count.toString()} players`,
    );

    // Notify server owners
    if (notifyOwners && discordClient) {
      logger.info(
        `[PlayerPruning] 📬 Sending notifications to server owners...`,
      );
      for (const summary of serverSummaries) {
        await notifyServerOwner(
          discordClient,
          summary.serverId,
          summary.playerDetails,
        );
      }
    } else if (notifyOwners && !discordClient) {
      logger.warn(
        `[PlayerPruning] ⚠️  Notifications requested but Discord client not provided`,
      );
    }

    const duration = Date.now() - startTime;
    logger.info(`[PlayerPruning] ============================================`);
    logger.info(`[PlayerPruning] ✅ PRUNING COMPLETE`);
    logger.info(`[PlayerPruning]   - Duration: ${duration.toString()}ms`);
    logger.info(
      `[PlayerPruning]   - Players pruned: ${deletion.playersDeleted.count.toString()}`,
    );
    logger.info(
      `[PlayerPruning]   - Accounts deleted: ${deletion.accountsDeleted.count.toString()}`,
    );
    logger.info(
      `[PlayerPruning]   - Participants deleted: ${deletion.participantsDeleted.count.toString()}`,
    );
    logger.info(
      `[PlayerPruning]   - Snapshots deleted: ${deletion.snapshotsDeleted.count.toString()}`,
    );
    logger.info(
      `[PlayerPruning]   - Servers affected: ${serverSummaries.length.toString()}`,
    );
    logger.info(
      `[PlayerPruning]   - Owners notified: ${notifyOwners ? "YES" : "NO"}`,
    );
    logger.info(`[PlayerPruning] ============================================`);

    return {
      totalPlayersPruned: deletion.playersDeleted.count,
      totalAccountsDeleted: deletion.accountsDeleted.count,
      totalParticipantsDeleted: deletion.participantsDeleted.count,
      totalSnapshotsDeleted: deletion.snapshotsDeleted.count,
      serverSummaries,
    };
  } catch (error) {
    logger.error("[PlayerPruning] ❌ Error pruning orphaned players:", error);
    throw error;
  }
}

/**
 * Run the player pruning task
 * This function is called by the cron job
 */
export async function runPlayerPruning(): Promise<void> {
  logger.info("[PlayerPruning] 🚀 Starting scheduled player pruning task");

  try {
    // Lazy import Discord client to avoid circular dependencies and test issues
    const { client } = await import("../../../discord/client.js");

    const result = await pruneOrphanedPlayers(unscopedPrisma, true, client);
    logger.info(`[PlayerPruning] ✅ Scheduled player pruning complete`);
    logger.info(
      `[PlayerPruning]   Summary: ${result.totalPlayersPruned.toString()} players, ${result.totalAccountsDeleted.toString()} accounts`,
    );
  } catch (error) {
    logger.error("[PlayerPruning] ❌ Scheduled player pruning failed:", error);
    throw error; // Re-throw so cron job can track failures
  }
}
