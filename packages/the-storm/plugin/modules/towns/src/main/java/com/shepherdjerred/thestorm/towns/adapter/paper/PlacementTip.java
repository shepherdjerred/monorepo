package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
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
            .hoverEvent(HoverEvent.showText(Component.text(TownsCopy.lockTipHover())));
    return Notices.info(Notices.LOCKS, TownsCopy.lockTipPrefix(who(starting))).append(settings);
  }

  private static String who(Lock.Options starting) {
    if (starting.sharedWithTown() && starting.sharedWithFriends()) {
      return TownsCopy.lockTipWhoTownFriends();
    }
    if (starting.sharedWithTown()) {
      return TownsCopy.lockTipWhoTown();
    }
    if (starting.sharedWithFriends()) {
      return TownsCopy.lockTipWhoFriends();
    }
    return TownsCopy.lockTipWhoSelf();
  }
}
