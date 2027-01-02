package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;

/** What the lab's towns are built of: how bots meet it, and how a replay paints it. */
enum Stuff {
  AIR(BlockShape.PASSABLE, "#000000"),
  GRASS(BlockShape.FULL, "#6a9a4a"),
  EARTH(BlockShape.FULL, "#7a5a3a"),
  ROAD(BlockShape.FULL, "#9a948a"),
  WALL(BlockShape.FULL, "#c8b898"),
  ROOF(BlockShape.FULL, "#8a4a38"),
  GLASS(BlockShape.PANE, "#b8d8e0"),
  HEDGE(BlockShape.FULL, "#3f6a30"),
  RUBBLE(BlockShape.FULL, "#6a645c"),
  WATER(BlockShape.LIQUID, "#3f76e4");

  private final BlockShape shape;
  private final String color;

  Stuff(BlockShape shape, String color) {
    this.shape = shape;
    this.color = color;
  }

  BlockGrid.Block block() {
    return new BlockGrid.Block(shape, shape == BlockShape.FULL, false, 0);
  }

  /** The colour it has in a replay, as {@code #rrggbb}. */
  String color() {
    return color;
  }
}
