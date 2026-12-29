package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;

/** The one-time note sent after a player's first automatic lock, with a click to the settings. */
final class PlacementTip {

  static final String COMMAND = "/lock settings";

  private PlacementTip() {}

  /**
   * Says who the new lock opens for, then offers {@code /lock settings}. A player {@code inTown}
   * whose lock is shared also learns that town mates can open it and how to stop that.
   */
  static Component message(Lock lock, boolean inTown) {
    var starting = lock.options().withShared(inTown);
    var tip = Notices.info(Notices.LOCKS, who(starting) + " ");
    if (inTown && starting.sharedWithTown()) {
      tip = tip.append(LockHints.sharedWithTown()).append(Component.space());
      if (lock.sharing().groups().townMove()) {
        tip =
            tip.append(Component.text(TownsCopy.workshopMoversDetail())).append(Component.space());
      }
    }
    if (starting.sharedWithFriends()) {
      tip = tip.append(Component.text(TownsCopy.workshopFuture())).append(Component.space());
    }
    return tip.append(Component.text(TownsCopy.lockTipSettings(), NamedTextColor.GRAY))
        .append(LockHints.command(COMMAND, TownsCopy.lockTipHover()))
        .append(LockReviews.button(TownsCopy.workshopTitle(), "/lock menu"));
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
