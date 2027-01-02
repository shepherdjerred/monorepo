package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import java.util.function.Predicate;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;

/** The blocks a war sets by itself, which its automatons are told of. */
final class Works {

  private final Predicate<Block> ground;
  private final BattleBots.Battle battle;

  /**
   * @param ground where a war may build: only what it may change is put back after it
   */
  Works(Predicate<Block> ground, BattleBots.Battle battle) {
    this.ground = ground;
    this.battle = battle;
  }

  /** Whether a war may build at {@code block}. */
  boolean allows(Block block) {
    return ground.test(block);
  }

  /** Makes {@code block} {@code data}; {@code physics} is whether its neighbours notice. */
  void set(Block block, BlockData data, boolean physics) {
    block.setBlockData(data, physics);
    battle.changed(new Spot(block.getX(), block.getY(), block.getZ()));
  }
}
