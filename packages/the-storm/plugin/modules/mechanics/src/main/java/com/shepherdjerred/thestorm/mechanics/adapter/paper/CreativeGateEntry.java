package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.creative.app.CreativeEntry;
import com.shepherdjerred.thestorm.essentials.app.TeleportGuards;
import com.shepherdjerred.thestorm.mechanics.app.StargateCounterKeys;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** The World Gate's way into Creative, which is a visit with its own inventory, not a teleport. */
final class CreativeGateEntry {

  private final TeleportGuards guards;
  private final Protection protection;
  private final CreativeEntry creative;
  private final GateTrips counted;

  CreativeGateEntry(ModuleContext context, GateTrips counted) {
    this.guards = context.services().require(TeleportGuards.class);
    this.protection = context.services().require(Protection.class);
    this.creative = context.services().require(CreativeEntry.class);
    this.counted = counted;
  }

  /** {@code player} stepped into the gate {@code gate} while it led to Creative. */
  void enter(Player player, UUID gate) {
    if (player.isInsideVehicle()) {
      tell(player, MechanicsCopy.stargateHubDismountCreative());
      return;
    }
    var location = creative.destination();
    var refusal = guards.check(player.getUniqueId(), location);
    if (refusal.isPresent()) {
      player.sendMessage(refusal.orElseThrow());
      return;
    }
    if (!protection
        .check(player.getUniqueId(), ProtectedAction.TELEPORT_INTO, location)
        .isAllowed()) {
      tell(player, MechanicsCopy.stargateHubCannotEnterCreative());
      return;
    }
    creative.enter(player);
    // Entry can still be refused; it has moved the player by the time it returns if it was not.
    var world = location.getWorld();
    if (player.getWorld().equals(world)) {
      counted.arrived(StargateCounterKeys.worldTrip(gate, world.getName()), world);
    }
  }

  private static void tell(Player player, String message) {
    player.sendMessage(Component.text(message));
  }
}
