package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.HashSet;
import java.util.Set;

/** Breaks anything in {@code ticks}, with sand and kept blocks where a test says. */
final class Tools implements BlockWork {
  private final int ticks;
  private final int blocks;
  final Set<BlockPos> sand = new HashSet<>();
  final Set<BlockPos> bedrock = new HashSet<>();
  final Set<BlockPos> kept = new HashSet<>();

  Tools(int ticks, int blocks) {
    this.ticks = ticks;
    this.blocks = blocks;
  }

  Tools sand(TestBlocks world, BlockPos cell) {
    world.set(cell, BlockShape.FULL);
    sand.add(cell);
    return this;
  }

  @Override
  public int breakTicks(int x, int y, int z) {
    return bedrock.contains(new BlockPos(x, y, z)) ? UNBREAKABLE : ticks;
  }

  @Override
  public boolean falls(int x, int y, int z) {
    return sand.contains(new BlockPos(x, y, z));
  }

  @Override
  public int blocks() {
    return blocks;
  }

  @Override
  public boolean mayBreak(int x, int y, int z) {
    return !kept.contains(new BlockPos(x, y, z));
  }
}
