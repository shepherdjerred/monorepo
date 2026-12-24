package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.land.Land;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/** Lets a guest builder take back a block they placed themselves through the protection port. */
final class GuestBreaks {

  private final Server server;
  private final Guard guard;
  private final GuestBuilds builds;

  GuestBreaks(Server server, Guard guard, GuestBuilds builds) {
    this.server = server;
    this.guard = guard;
    this.builds = builds;
  }

  /** Whether {@code player}, a guest on {@code land}, placed the block at {@code location}. */
  boolean owns(UUID player, Location location, Land land) {
    Player online = server.getPlayer(player);
    if (online == null || !guard.isGuest(online, land)) {
      return false;
    }
    Block block = Guard.world(location).getBlockAt(location);
    return player.equals(builds.placedBy(block));
  }
}
