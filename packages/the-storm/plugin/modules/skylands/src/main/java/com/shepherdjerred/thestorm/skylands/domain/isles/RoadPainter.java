package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band.KERB;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band.PAVING;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band.POSTS;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band.SHOULDER;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band.STRIPE;

import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Band;
import com.shepherdjerred.thestorm.skylands.domain.isles.Road.Cell;

/** Draws the main road. It cuts through banks, stands on a wall over hollows and crosses water. */
final class RoadPainter {
  static final Block BRICKS = Block.of("stone_bricks");
  static final Block MOSSY_BRICKS = Block.of("mossy_stone_bricks");
  static final Block CRACKED_BRICKS = Block.of("cracked_stone_bricks");
  static final Block CUT_SANDSTONE = Block.of("cut_sandstone");
  static final Block SMOOTH_SANDSTONE = Block.of("smooth_sandstone");
  static final Block POLISHED_ANDESITE = Block.of("polished_andesite");
  static final Block COBBLESTONE = Block.of("cobblestone");
  private static final Block MOSSY_SLAB = Block.of("mossy_stone_brick_slab[type=bottom]");
  private static final Block SANDSTONE_SLAB = Block.of("cut_sandstone_slab[type=bottom]");
  private static final Block BRICK_SLAB = Block.of("stone_brick_slab[type=bottom]");
  private static final Block BRICK_WALL = Block.of("stone_brick_wall");
  private static final Block LAMP_FOOT = Block.of("chiseled_sandstone");
  private static final Block LAMP_POST = Block.of("sandstone_wall");
  private static final Block LAMP_CAP = Block.of("waxed_oxidized_cut_copper");
  private static final Block LAMP = Block.of("waxed_copper_lantern");

  private final Ground ground;
  private final Road road;
  private final Noise noise;

  RoadPainter(Ground ground, Road road) {
    this.ground = ground;
    this.road = road;
    noise = ground.noise;
  }

  void draw(BlockChunk c) {
    var slab = road.slabs().get(Grid.key(c.x0() >> 4, c.z0() >> 4));
    if (slab != null) {
      for (var k = 0; k < BlockChunk.LAYER; k++) {
        var cell = slab.cell(k);
        if (cell == null) continue;
        var s = ground.span(cell.land(), c.x0() + k % 16, c.z0() + k / 16);
        if (s != null) new Column(c, cell, s, k).draw();
      }
    }
    for (var l : road.lamps()) if (c.has(l.feet().x(), 0, l.feet().z())) lamp(c, l);
  }

  private final class Column {
    private final BlockChunk c;
    private final Cell cell;
    private final Span s;
    private final int x;
    private final int z;

    /** The full block right under somebody's feet. */
    private final int top;

    Column(BlockChunk c, Cell cell, Span s, int k) {
      this.c = c;
      this.cell = cell;
      this.s = s;
      x = c.x0() + k % 16;
      z = c.z0() + k / 16;
      top = cell.feet() - 1;
    }

    void draw() {
      if (worn()) {
        clear(Math.max(top, s.top()) + 1, top + 4);
        return;
      }
      clear(top + 1, Math.max(s.top() + 3, top + 5));
      var base = s.wet() ? top - 1 : s.top();
      for (var y = Math.min(base, top - 1); y <= top; y++) c.set(x, y, z, stone(y));
      if (cell.slab()) c.set(x, cell.feet(), z, slab());
      if (s.wet() && past(SHOULDER) && Math.floorMod(x, 5) == 0 && Math.floorMod(z, 5) == 0) {
        for (var y = top - 2; y > s.top(); y--) c.set(x, y, z, BRICKS);
      }
      if (past(POSTS) && top - s.top() > 2 && edge()) c.set(x, cell.feet(), z, BRICK_WALL);
    }

    /** Here and there grass has taken the kerb back. */
    private boolean worn() {
      return past(KERB)
          && noise.at(x / 4.0, z / 4.0, 403) > .25
          && Math.abs(s.top() - top) < 2
          && !s.wet();
    }

    private void clear(int from, int to) {
      for (var y = from; y <= to; y++) c.set(x, y, z, null);
    }

    private boolean past(Band band) {
      return cell.band().past(band);
    }

    private Block stone(int y) {
      if (y == top && !cell.slab()) {
        return past(STRIPE) ? pave(noise, x, z) : CUT_SANDSTONE;
      }
      if (y >= top - 1) return BRICKS;
      return past(PAVING) ? wall(y) : COBBLESTONE;
    }

    private Block wall(int y) {
      var v = noise.at(x / 4.0, y / 3.0, z / 4.0, 88);
      if (v > .4) return MOSSY_BRICKS;
      return v < -.35 ? SMOOTH_SANDSTONE : BRICKS;
    }

    private Block slab() {
      if (noise.at(x / 3.0, z / 3.0, 91) > .45) return MOSSY_SLAB;
      return past(STRIPE) ? BRICK_SLAB : SANDSTONE_SLAB;
    }

    /** No road on one side only, so a parapet belongs here. */
    private boolean edge() {
      var ends = (road.at(x + 1, z) == null) != (road.at(x - 1, z) == null);
      var sides = (road.at(x, z + 1) == null) != (road.at(x, z - 1) == null);
      return ends || sides;
    }
  }

  /** Old paving, shared with the bridges. */
  static Block pave(Noise noise, int x, int z) {
    var q = noise.at(x / 3.0, z / 3.0, 91);
    if (q > .5) return MOSSY_BRICKS;
    if (q < -.45) return CRACKED_BRICKS;
    return q < 0 ? POLISHED_ANDESITE : BRICKS;
  }

  private void lamp(BlockChunk c, Road.Lamp lamp) {
    var x = lamp.feet().x();
    var z = lamp.feet().z();
    if (road.at(x, z) != null) return;
    var s = ground.span(lamp.land(), x, z);
    if (s == null || s.wet() || Math.abs(s.top() + 1 - lamp.feet().y()) > 3) return;
    var y = s.top() + 1;
    for (var k = 0; k < 8; k++) c.set(x, y + k, z, null);
    c.set(x, y, z, LAMP_FOOT);
    c.set(x, y + 1, z, LAMP_POST);
    c.set(x, y + 2, z, LAMP_POST);
    c.set(x, y + 3, z, LAMP_CAP);
    c.set(x, y + 4, z, LAMP);
  }
}
