package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.creative.app.CreativeEntry;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Pos;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.ServerGate;
import net.kyori.adventure.text.Component;
import org.bukkit.World;
import org.bukkit.entity.Player;

/** Where the World Gate's destinations are in the running server. */
final class WorldGateDestinations {
  private final ModuleContext context;

  WorldGateDestinations(ModuleContext context) {
    this.context = context;
  }

  /**
   * Refuses a gate that names a world the server has not loaded, or another creative entry than the
   * creative module's. A generated world that stays closed is no fault of the gate.
   */
  void require(ServerGate gate) {
    var generated = GeneratedWorlds.from(context.services());
    for (var destination : gate.destinations()) {
      if (generated.isMissing(destination.world())) continue;
      if (context.plugin().getServer().getWorld(destination.world()) == null) {
        throw new IllegalStateException(
            "server Stargate destination is not loaded: " + destination.world());
      }
      if (destination.kind() == ServerGate.Kind.CREATIVE) requireCreativeEntry(destination);
    }
  }

  private void requireCreativeEntry(ServerGate.Destination destination) {
    var entry = context.services().require(CreativeEntry.class).destination();
    if (!entry.getWorld().getName().equals(destination.world())
        || !PaperGrid.pos(entry).equals(destination.landing())) {
      throw new IllegalStateException(
          "server Stargate creative destination does not match creative entry");
    }
  }

  /** The block a traveller to {@code destination} lands on in {@code world}. */
  static Pos landing(World world, ServerGate.Destination destination) {
    var landing = destination.landing();
    if (destination.kind() != ServerGate.Kind.SPAWN) return landing;
    var spawn = PaperGrid.pos(world.getSpawnLocation());
    return new Pos(spawn.x() + landing.x(), spawn.y() + landing.y(), spawn.z() + landing.z());
  }

  /** What to tell {@code player} when {@code world} is not loaded. */
  Component closed(Player player, String world) {
    return context
        .services()
        .find(WorldEntry.class)
        .flatMap(entry -> entry.refusal(player.getName(), world))
        .map(WorldEntry.Refusal::message)
        .orElseGet(() -> Replies.travelNotice(MechanicsCopy.stargateHubWorldUnloaded()));
  }
}
