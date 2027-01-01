package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * Everything that is built at one site.
 *
 * @param shaped the part made for this one gap, drawn first
 * @param stamps authored pieces, in the order they are drawn
 * @param people where somebody lives
 */
record Structure(Site site, @Nullable Shaped shaped, List<Stamp> stamps, List<Spot> people) {
  /** Beyond its radius, how far a site's blocks may reach. */
  private static final int MARGIN = 50;

  private static final Block LIGHT = Block.of("light[level=10]");

  Structure {
    stamps = List.copyOf(stamps);
    people = List.copyOf(people);
  }

  boolean reaches(BlockChunk c) {
    return site.away(c.x0() + 8, c.z0() + 8) < site.kind().radius() + MARGIN;
  }

  /**
   * Every named cell, by piece. A bridge that reaches across has a chest where others have a vault.
   */
  List<Mark> marks(Mark.Who who) {
    var calm = site.kind() == Kind.GREAT_BRIDGE && site.floor() == 0;
    var out = new ArrayList<Mark>();
    for (var part = 0; part < stamps.size(); part++) {
      for (var named : stamps.get(part).named()) {
        var name = calm && named.name().equals("vault") ? "chest" : named.name();
        out.add(new Mark(who, part, name, named.at()));
      }
    }
    return List.copyOf(out);
  }

  void draw(BlockChunk c) {
    if (shaped != null) shaped.draw(c);
    for (var stamp : stamps) stamp.draw(c);
    switch (site.kind()) {
      case GREAT_BRIDGE -> bridge(c);
      case CLOCKWORK_OBSERVATORY -> unlock(c);
      default -> {
        // Every other kind is exactly its pieces.
      }
    }
  }

  /** The way to the observatory's vault stands open until the ring puzzle exists. */
  private void unlock(BlockChunk c) {
    for (var k = 0; k < 49; k++) {
      var x = site.x() + k % 7 - 3;
      var z = site.z() + k / 7 - 3;
      var b = c.get(x, site.y() + 5, z);
      if (b != null && b.state().startsWith("waxed_copper_grate")) c.set(x, site.y() + 5, z, null);
    }
  }

  /** A bridge is a gatehouse at each end, then the hall over its middle pier. */
  private void bridge(BlockChunk c) {
    glow(c, stamps.get(0));
    glow(c, stamps.get(1));
    if (site.floor() == 0) calm(c, stamps.get(2).at());
  }

  /** Hidden light where the road meets a gatehouse, outside the reach of its lamps. */
  private static void glow(BlockChunk c, Stamp gate) {
    for (var k = 0; k < 4; k++) {
      var side = k < 2 ? -3 : 3;
      var out = k % 2 == 0 ? -12 : 11;
      var at = gate.at();
      var x = at.x() + Turn.x(side, out, gate.turn());
      var z = at.z() + Turn.z(side, out, gate.turn());
      for (var y = at.y() - 2; y < at.y() + 4; y++) {
        if (c.open(x, y, z) && c.get(x, y - 1, z) != null) {
          c.set(x, y, z, LIGHT);
          break;
        }
      }
    }
  }

  /** A bridge anybody can walk across holds an ordinary chest, not a vault. */
  private static void calm(BlockChunk c, Spot hall) {
    for (var k = 0; k < 19 * 19; k++) {
      var x = hall.x() + k % 19 - 9;
      var z = hall.z() + k / 19 - 9;
      for (var y = hall.y() - 14; y < hall.y() + 12; y++) {
        var b = c.get(x, y, z);
        if (b != null && b.name().equals("vault")) c.set(x, y, z, chest(b));
      }
    }
  }

  private static Block chest(Block vault) {
    for (var side : Turn.COMPASS) {
      if (vault.state().contains("facing=" + side)) return Block.of("chest[facing=" + side + "]");
    }
    throw new IllegalArgumentException("A vault faces somewhere: " + vault);
  }
}
