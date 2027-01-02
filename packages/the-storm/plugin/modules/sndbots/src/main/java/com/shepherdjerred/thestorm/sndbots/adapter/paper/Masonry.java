package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;

/** What only the server itself knows of breaking and placing blocks. */
interface Masonry {

  /**
   * The share of {@code data} that {@code tool} breaks each tick in the hand of a body on dry
   * ground. Any thread may ask.
   */
  double perTick(BlockData data, Material tool);

  /** The share of {@code block} that {@code body} breaks each tick as it is now. */
  double perTick(Block block, Player body);

  /** Whether {@code data} gives way to a block put there. Any thread may ask. */
  boolean yields(BlockData data);

  /** Whether blocks of {@code type} hold something, as chests, signs and spawners do. */
  boolean holds(Material type);

  /**
   * Shows players {@code block} {@code done} broken, 0 to 1, by the breaker numbered {@code by}.
   */
  void crack(Block block, double done, int by);

  /** The sound of {@code block} being struck. */
  void strike(Block block);

  /** The sound and the dust of {@code block} breaking. */
  void shatter(Block block);

  /** The sound of {@code block} having been placed. */
  void settle(Block block);
}
