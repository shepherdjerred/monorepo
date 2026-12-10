package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.world.WorldExits;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/** Short player-facing lines. */
final class Messages {

  private Messages() {}

  static Component info(String text) {
    return Component.text(text, NamedTextColor.GRAY);
  }

  static Component error(String text) {
    return Component.text(text, NamedTextColor.RED);
  }

  /**
   * A refusal to leave the sealed world {@code player} stands in, naming that world's way out when
   * its owner registered one.
   */
  static Component outOfSealed(String text, WorldExits exits, Player player) {
    return exits
        .exitFor(player.getWorld())
        .map(exit -> error(text).append(Component.space()).append(exit.hint()))
        .orElseGet(() -> error(text));
  }
}
