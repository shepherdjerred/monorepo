package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations;
import java.util.Optional;

/**
 * Makes every essentials teleport ask {@link WorldEntry} before it starts, so the player hears why
 * before waiting or paying, and sends players a world refuses to the server's spawn.
 */
public final class EntryGuard {
  private EntryGuard() {}

  public static void install(
      ModuleContext context, GuardRegistry guards, RuntimeDestinations destinations) {
    var server = context.plugin().getServer();
    var entry = context.services().require(WorldEntry.class);
    entry.sendTo(() -> Positions.toLocation(server, destinations.spawn()));
    guards.add((mover, destination) -> {
      var player = server.getPlayer(mover);
      var world = destination.getWorld();
      // Guards are also asked about the place a player is leaving, which must stay allowed.
      if (player == null || world == null || world.equals(player.getWorld())) {
        return Optional.empty();
      }
      return entry.refusal(player.getName(), world.getName()).map(WorldEntry.Refusal::message);
    });
  }
}
