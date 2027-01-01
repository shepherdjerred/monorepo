package com.shepherdjerred.thestorm.core.world;

import java.util.function.Consumer;
import org.bukkit.entity.Player;

/** Returns a player from Arena before another game can capture their belongings. */
@FunctionalInterface
public interface ArenaDeparture {
  /** Completes on the main thread, after Arena confirms the restore if one was required. */
  void prepare(Player player, Consumer<Boolean> done);
}
