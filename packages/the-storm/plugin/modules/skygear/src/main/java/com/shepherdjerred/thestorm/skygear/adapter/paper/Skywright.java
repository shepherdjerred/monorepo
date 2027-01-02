package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import org.bukkit.entity.Player;

/**
 * Who the Skywright trades with. They stand at Spawn before Skylands opens, so until then only
 * players who may already enter it get the trades and the free charm. Once it is open, everyone
 * does, also a player who still has to earn entry.
 */
final class Skywright {
  private final WorldEntry entry;
  private final String skylands;
  private final TradeDesk desk;

  Skywright(WorldEntry entry, String skylands, TradeDesk desk) {
    this.entry = entry;
    this.skylands = skylands;
    this.desk = desk;
  }

  /** {@code player} asks the Skywright for their trades. */
  void trade(Player player) {
    if (!entry.open(skylands) && entry.refusal(player.getName(), skylands).isPresent()) {
      GearRuntime.tell(player, SkygearCopy.tradeNotOpen());
      return;
    }
    desk.open(player);
  }
}
