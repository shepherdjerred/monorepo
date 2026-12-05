/**
 * Voice Manager
 *
 * Manages Discord voice connections for Hey Scout voice-assistant sessions
 * (one undeafened connection per guild).
 */

import type {
  DiscordGuildId,
  DiscordChannelId,
} from "@scout-for-lol/domain/identity/discord.ts";
import {
  joinVoiceChannel,
  VoiceConnectionStatus,
  entersState,
  getVoiceConnection,
  type VoiceConnection,
} from "@discordjs/voice";
import type { Client } from "discord.js";
import { createLogger } from "#src/logger.ts";
import { enqueuePerKey } from "#src/utils/enqueue-per-key.ts";

const logger = createLogger("voice-manager");

/**
 * What this manager needs from a live connection. `VoiceConnection` satisfies
 * it structurally; tests inject plain fakes through the `establish` seam.
 */
export type VoiceManagerConnection = {
  readonly state: { readonly status: VoiceConnectionStatus };
  readonly destroy: () => void;
};

/**
 * Joins the channel and resolves once the connection is usable. The
 * implementation owns transport details (fetching the channel, ready/timeouts,
 * reconnect races); `onConnectionLost` fires when a connection is gone for
 * good so the manager can forget it.
 */
export type EstablishVoiceConnection<C extends VoiceManagerConnection> =
  (input: {
    client: Client;
    guildId: DiscordGuildId;
    channelId: DiscordChannelId;
    onConnectionLost: () => void;
  }) => Promise<C>;

/**
 * Manages Discord voice connections per guild.
 */
export class VoiceManager<C extends VoiceManagerConnection> {
  private client: Client | null = null;
  private readonly connections = new Map<DiscordGuildId, C>();
  private readonly connectionLostListeners: ((
    guildId: DiscordGuildId,
  ) => void)[] = [];
  /**
   * Serializes `joinChannel` per guild so concurrent joins cannot both
   * observe the same pre-join state, call `establish()` in parallel, and
   * leak whichever connection resolves first.
   */
  private readonly connectionQueues = new Map<
    DiscordGuildId,
    Promise<unknown>
  >();

  constructor(private readonly establish: EstablishVoiceConnection<C>) {}

  /**
   * Initialize with Discord client
   */
  setClient(client: Client): void {
    this.client = client;
    logger.info("Voice manager initialized with Discord client");
  }

  /**
   * Get the Discord client
   */
  getClient(): Client | null {
    return this.client;
  }

  /** Notify when an established connection is lost (not on deliberate leaves). */
  onConnectionLost(listener: (guildId: DiscordGuildId) => void): void {
    this.connectionLostListeners.push(listener);
  }

  getConnection(guildId: DiscordGuildId): C | undefined {
    return this.connections.get(guildId);
  }

  /**
   * Join a voice channel, replacing any existing connection for the guild.
   */
  async joinChannel(
    guildId: DiscordGuildId,
    channelId: DiscordChannelId,
  ): Promise<C> {
    if (!this.client) {
      throw new Error("Discord client not initialized");
    }
    return await enqueuePerKey(
      this.connectionQueues,
      guildId,
      async () => await this.joinChannelLocked(guildId, channelId),
    );
  }

  private async joinChannelLocked(
    guildId: DiscordGuildId,
    channelId: DiscordChannelId,
  ): Promise<C> {
    if (!this.client) {
      throw new Error("Discord client not initialized");
    }

    // Disconnect existing connection if any
    const existingConnection = this.connections.get(guildId);
    if (existingConnection !== undefined) {
      existingConnection.destroy();
      this.forget(guildId);
    }

    const connection = await this.establish({
      client: this.client,
      guildId,
      channelId,
      onConnectionLost: () => {
        if (this.connections.get(guildId) !== connection) return;
        this.forget(guildId);
        logger.warn(`Voice connection lost for guild ${guildId}`);
        for (const listener of this.connectionLostListeners) {
          listener(guildId);
        }
      },
    });

    this.connections.set(guildId, connection);
    logger.info(`Joined voice channel ${channelId} in guild ${guildId}`);
    return connection;
  }

  /**
   * Leave a voice channel.
   */
  leaveChannel(guildId: DiscordGuildId): void {
    const connection = this.connections.get(guildId);
    if (connection) {
      connection.destroy();
      this.forget(guildId);
      logger.info(`Left voice channel in guild ${guildId}`);
    }
  }

  /**
   * Leave all voice channels
   */
  leaveAll(): void {
    for (const guildId of this.connections.keys()) {
      this.leaveChannel(guildId);
    }
  }

  /**
   * Check if connected to a guild's voice channel
   */
  isConnected(guildId: DiscordGuildId): boolean {
    const connection = this.connections.get(guildId);
    return connection?.state.status === VoiceConnectionStatus.Ready;
  }

  private forget(guildId: DiscordGuildId): void {
    this.connections.delete(guildId);
  }
}

/** The production transport: discord.js channel fetch + @discordjs/voice join. */
export const establishDiscordVoiceConnection: EstablishVoiceConnection<
  VoiceConnection
> = async ({ client, guildId, channelId, onConnectionLost }) => {
  const channel = await client.channels.fetch(channelId);
  if (channel?.isVoiceBased() !== true) {
    throw new Error(`Channel ${channelId} is not a voice channel`);
  }

  // Discord.js isVoiceBased() is a type guard that narrows to VoiceBasedChannel
  // VoiceBasedChannel has the properties we need (id, guild, guild.voiceAdapterCreator)
  const voiceChannel = channel;

  // @discordjs/voice keeps its own per-guild registry; drop anything it still
  // tracks so the fresh join starts from a clean slate.
  getVoiceConnection(guildId)?.destroy();

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: voiceChannel.guild.id,
    adapterCreator: voiceChannel.guild.voiceAdapterCreator,
    // The assistant must hear the channel so its receiver works.
    selfDeaf: false,
    selfMute: false,
  });

  // Wait for connection to be ready
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
  } catch (error) {
    connection.destroy();
    throw new Error(`Failed to connect to voice channel: ${String(error)}`, {
      cause: error,
    });
  }

  // Handle disconnections
  connection.on(VoiceConnectionStatus.Disconnected, () => {
    void (async () => {
      try {
        // Try to reconnect
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        // Couldn't reconnect, clean up
        connection.destroy();
        onConnectionLost();
      }
    })();
  });

  return connection;
};

/**
 * Singleton voice manager instance
 */
export const voiceManager = new VoiceManager<VoiceConnection>(
  establishDiscordVoiceConnection,
);
