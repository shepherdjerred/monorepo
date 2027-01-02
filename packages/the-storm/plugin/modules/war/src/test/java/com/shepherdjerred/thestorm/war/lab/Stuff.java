package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.sim.Matter;

/** What the lab's towns are built of: how bots meet it, and how a replay paints it. */
enum Stuff {
  AIR(BlockShape.PASSABLE, Matter.FAST, "#000000"),
  GRASS(BlockShape.FULL, Matter.TURF, "#6a9a4a"),
  EARTH(BlockShape.FULL, Matter.EARTH, "#7a5a3a"),
  ROAD(BlockShape.FULL, Matter.STONE, "#9a948a"),
  WALL(BlockShape.FULL, Matter.TIMBER, "#c8b898"),
  ROOF(BlockShape.FULL, Matter.STONE, "#8a4a38"),
  GLASS(BlockShape.PANE, Matter.GLASS, "#b8d8e0"),
  HEDGE(BlockShape.FULL, Matter.LEAVES, "#3f6a30"),
  RUBBLE(BlockShape.FULL, Matter.STONE, "#6a645c"),
  WATER(BlockShape.LIQUID, Matter.FAST, "#3f76e4");

  private final BlockShape shape;
  private final Matter matter;
  private final String color;

  Stuff(BlockShape shape, Matter matter, String color) {
    this.shape = shape;
    this.matter = matter;
    this.color = color;
  }

  Block block() {
    return new Block(shape, shape == BlockShape.FULL, false, 0);
  }

  /** How hard it is to break. */
  Matter matter() {
    return matter;
  }

  /** The colour it has in a replay, as {@code #rrggbb}. */
  String color() {
    return color;
  }
}
