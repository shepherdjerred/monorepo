package com.shepherdjerred.thestorm.mechanics.app;

import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateLimits;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import org.bukkit.entity.Player;

/** The live track and town checks shared by Stargate creation and travel. Main thread only. */
public record StargateAccess(TrackLevels tracks, TownMembership towns, StargateLimits limits) {

  public static final String USE_RESTRICTED = "thestorm.stargates.use-restricted";

  /** A player may use the network only while its current access rules permit them. */
  public boolean mayUse(Player player, NetworkAccess network) {
    return player.hasPermission(USE_RESTRICTED) || belongsTo(player, network);
  }

  /** The player's Mechanic level; 0 until their track data has loaded. */
  public int level(Player player) {
    return tracks.level(player, Track.MECHANIC);
  }

  /** Track data must have loaded and the player's level must allow at least one gate. */
  public boolean mayCreate(Player player, NetworkAccess network) {
    return tracks.isLoaded(player.getUniqueId())
        && limits.at(level(player)) > 0
        && belongsTo(player, network);
  }

  private boolean belongsTo(Player player, NetworkAccess network) {
    var playerId = player.getUniqueId();
    return network.permits(playerId, townId -> towns.isMember(playerId, townId));
  }
}
