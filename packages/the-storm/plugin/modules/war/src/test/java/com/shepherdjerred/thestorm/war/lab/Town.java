package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.battle.Surveyed;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Workshare;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.Map;
import java.util.UUID;

/**
 * Somewhere to fight.
 *
 * @param name what a replay calls it
 * @param land its blocks as they stand before a battle
 * @param field the ground bots may walk on, and the two bases
 * @param area the chunks that count
 */
record Town(String name, Landscape land, BattleBots.Field field, WarConfig.Area area) {

  private static final int CHUNK = 16;
  private static final int MIN_Y = 54;
  private static final int MAX_Y = 78;

  /** Where feet stand on the flat. */
  static final int GROUND = 64;

  /** How many chunks beyond those that count automatons may walk. */
  private static final int MARGIN = 3;

  private static final int ROAD = 5;
  private static final int WALLS = 4;

  /**
   * A flat made-up town of 7 by 6 chunks, as big as the demo's smaller battlefield: a road round
   * every chunk, and on each plot a house with a door to either road and windows, or a garden
   * behind hedges. Attackers arrive from the west; defenders start in the east.
   */
  static Town flat() {
    return flat("flat town", new WarConfig.Area(new Tile(0, 0), new Tile(6, 5)));
  }

  /** The same kind of town, only 3 by 3 chunks, for battles that are over in a moment. */
  static Town hamlet() {
    return flat("hamlet", new WarConfig.Area(new Tile(0, 0), new Tile(2, 2)));
  }

  static Town named(String name) {
    return switch (name) {
      case "flat" -> flat();
      case "hamlet" -> hamlet();
      default -> throw new IllegalArgumentException("no town " + name + "; flat or hamlet");
    };
  }

  private static Town flat(String name, WarConfig.Area area) {
    var middle = (area.to().z() + 1) / 2 * CHUNK + 2.5;
    var end = (area.to().x() + 1) * CHUNK;
    var field =
        new BattleBots.Field(
            new UUID(0, 0),
            new BattleBots.Extent(
                new Cell(-MARGIN, -MARGIN),
                new Cell(area.to().x() + MARGIN, area.to().z() + MARGIN),
                MIN_Y,
                MAX_Y),
            Map.of(
                Side.ATTACKERS.key(), new Spot(-29.5, GROUND, middle),
                Side.DEFENDERS.key(), new Spot(end - 3.5, GROUND, middle)));
    var land = new Landscape(Surveyed.bounds(field));
    var low = land.bounds().origin();
    var far = low.offset(land.bounds().sizeX() - 1, 0, land.bounds().sizeZ() - 1);
    land.fill(low, far.offset(0, GROUND - 2 - MIN_Y, 0), Stuff.EARTH);
    land.fill(new BlockPos(low.x(), GROUND - 1, low.z()), at(far, GROUND - 1), Stuff.GRASS);
    for (var x = area.from().x(); x <= area.to().x(); x++) {
      for (var z = area.from().z(); z <= area.to().z(); z++) build(land, new Tile(x, z));
    }
    return new Town(name, land, field, area);
  }

  private static BlockPos at(BlockPos cell, int y) {
    return new BlockPos(cell.x(), y, cell.z());
  }

  private static void build(Landscape land, Tile tile) {
    var corner = new BlockPos(tile.minBlockX(), GROUND, tile.minBlockZ());
    var end = CHUNK - 1;
    land.fill(corner.offset(0, -1, 0), corner.offset(end, -1, ROAD - 1), Stuff.ROAD);
    land.fill(corner.offset(0, -1, 0), corner.offset(ROAD - 1, -1, end), Stuff.ROAD);
    var plot = corner.offset(ROAD + 1, 0, ROAD + 1);
    if ((tile.x() + 2 * tile.z()) % 3 == 0) garden(land, plot);
    else house(land, plot);
  }

  private static void house(Landscape land, BlockPos plot) {
    var size = 8;
    land.fill(plot, plot.offset(size, WALLS - 1, size), Stuff.WALL);
    land.fill(plot.offset(1, 0, 1), plot.offset(size - 1, WALLS - 1, size - 1), Stuff.AIR);
    land.fill(plot.offset(0, WALLS, 0), plot.offset(size, WALLS, size), Stuff.ROOF);
    land.fill(plot.offset(3, 0, 0), plot.offset(4, 1, 0), Stuff.AIR);
    land.fill(plot.offset(0, 0, 3), plot.offset(0, 1, 4), Stuff.AIR);
    land.fill(plot.offset(6, 1, 0), plot.offset(7, 1, 0), Stuff.GLASS);
    land.fill(plot.offset(size, 1, 3), plot.offset(size, 1, 5), Stuff.GLASS);
    land.fill(plot.offset(3, 1, size), plot.offset(5, 1, size), Stuff.GLASS);
  }

  private static void garden(Landscape land, BlockPos plot) {
    land.fill(plot, plot.offset(8, 0, 0), Stuff.HEDGE);
    land.fill(plot.offset(0, 0, 8), plot.offset(8, 1, 8), Stuff.HEDGE);
    land.fill(plot.offset(3, 0, 0), plot.offset(5, 0, 0), Stuff.AIR);
    land.fill(plot.offset(4, 0, 4), plot.offset(4, 3, 4), Stuff.HEDGE);
  }

  Surveyed survey() {
    return Surveyed.of(field, land.blocks().publish(), Workshare.ALONE, System::nanoTime);
  }
}
