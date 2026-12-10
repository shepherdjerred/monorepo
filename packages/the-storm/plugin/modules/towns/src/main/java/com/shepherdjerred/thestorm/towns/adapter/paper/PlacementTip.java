package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;

/** The one-time note sent after a player's first automatic lock, with a click to the settings. */
final class PlacementTip {

  static final String COMMAND = "/lock settings";

  private PlacementTip() {}

  /** Says who the new lock opens for, then offers {@code /lock settings}. */
  static Component message(Lock.Options starting) {
    var settings =
        Component.text(COMMAND, NamedTextColor.AQUA, TextDecoration.UNDERLINED)
            .clickEvent(ClickEvent.runCommand(COMMAND))
            .hoverEvent(HoverEvent.showText(Component.text("Change what auto-locks")));
    return Notices.info(Notices.LOCKS, who(starting) + " Click to change what auto-locks: ")
        .append(settings);
  }

  private static String who(Lock.Options starting) {
    if (starting.sharedWithTown() && starting.sharedWithFriends()) {
      return "Locked for you, your town and your friends.";
    }
    if (starting.sharedWithTown()) {
      return "Locked for you and your town.";
    }
    if (starting.sharedWithFriends()) {
      return "Locked for you and your friends.";
    }
    return "Locked for you.";
  }
}
