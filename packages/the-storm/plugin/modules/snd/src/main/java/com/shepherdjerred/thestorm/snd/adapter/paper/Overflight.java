package com.shepherdjerred.thestorm.snd.adapter.paper;

import org.bukkit.GameMode;
import org.bukkit.entity.Player;

/** Flying over a map before the match, in adventure mode and unhurt. */
final class Overflight {

  private Overflight() {}

  static void begin(Player player) {
    player.setGameMode(GameMode.ADVENTURE);
    player.setAllowFlight(true);
    player.setFlying(true);
    player.setFallDistance(0);
  }

  /** Puts {@code player} back in the air after a kit change, which empties and grounds them. */
  static void keep(Player player) {
    if (!player.getAllowFlight()) {
      begin(player);
    }
  }
}
