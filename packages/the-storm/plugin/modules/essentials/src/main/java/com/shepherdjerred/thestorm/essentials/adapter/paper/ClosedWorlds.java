package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import org.bukkit.entity.Player;

/** What a player hears about a saved place in a world that is not loaded. */
final class ClosedWorlds {
  private ClosedWorlds() {}

  /** Tells {@code player} why {@code world} is closed, in its owner's words when it has any. */
  static void tell(Services services, Player player, String world) {
    services
        .find(WorldEntry.class)
        .flatMap(entry -> entry.refusal(player.getName(), world))
        .ifPresentOrElse(
            refusal -> player.sendMessage(HouseStyle.error(Say.TELEPORT, refusal.message())),
            () -> Say.error(player, Say.TELEPORT, EssentialsCopy.teleportWorldNotLoaded(world)));
  }
}
