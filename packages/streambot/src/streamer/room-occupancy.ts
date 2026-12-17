import type {
  ChannelId,
  GuildId,
} from "@shepherdjerred/streambot/types/ids.ts";

/**
 * Which voice rooms currently have no human listener, as `VoiceTopologyWatcher` sees them.
 *
 * The watcher owns the definition: a room is alone from the moment its alone grace timer starts
 * until a human returns or the timer ends the room. Playback reads it to decide whether a send-side
 * stall is a broken track (retry) or just Discord not carrying audio to an empty channel (hold).
 */
export class RoomOccupancy {
  private readonly aloneRooms = new Set<string>();

  markAlone(guildId: GuildId, channelId: ChannelId): void {
    this.aloneRooms.add(roomKey(guildId, channelId));
  }

  markOccupied(guildId: GuildId, channelId: ChannelId): void {
    this.aloneRooms.delete(roomKey(guildId, channelId));
  }

  isAlone(guildId: GuildId, channelId: ChannelId): boolean {
    return this.aloneRooms.has(roomKey(guildId, channelId));
  }

  clear(): void {
    this.aloneRooms.clear();
  }
}

function roomKey(guildId: GuildId, channelId: ChannelId): string {
  return `${guildId}:${channelId}`;
}
