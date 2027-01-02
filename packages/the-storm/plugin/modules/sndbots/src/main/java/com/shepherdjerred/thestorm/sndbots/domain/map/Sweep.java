package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Capsule;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.IntStream;

/**
 * What a moving body needs of the cells it passes, relative to where it set off: which must be
 * clear, which must be water, and the sets of which any one must catch it.
 */
final class Sweep {
  private final byte[] clear;
  private final boolean[] overSlab;
  private final byte[] water;
  private final byte[][] catches;

  private Sweep(Builder builder) {
    clear = flat(builder.clear.keySet());
    overSlab = new boolean[builder.clear.size()];
    var cell = 0;
    for (var allowed : builder.clear.values()) overSlab[cell++] = allowed;
    water = flat(builder.water);
    catches = builder.catches.stream().map(Sweep::flat).toArray(byte[][]::new);
  }

  private static byte[] flat(Iterable<BlockPos> cells) {
    var list = new ArrayList<BlockPos>();
    cells.forEach(list::add);
    var flat = new byte[list.size() * 3];
    for (var i = 0; i < list.size(); i++) {
      flat[i * 3] = (byte) list.get(i).x();
      flat[i * 3 + 1] = (byte) list.get(i).y();
      flat[i * 3 + 2] = (byte) list.get(i).z();
    }
    return flat;
  }

  /** Whether the cells around a body that set off from a cell are as it needs them. */
  boolean passes(Footing footing, int x, int y, int z) {
    for (var cell = 0; cell < overSlab.length; cell++) {
      var code = footing.at(x + clear[cell * 3], y + clear[cell * 3 + 1], z + clear[cell * 3 + 2]);
      if (CellCode.blocks(code) && !(overSlab[cell] && CellCode.is(code, BlockShape.SLAB_BOTTOM)))
        return false;
    }
    for (var cell = 0; cell < water.length; cell += 3)
      if (!footing.swims(x + water[cell], y + water[cell + 1], z + water[cell + 2])) return false;
    return caught(footing, x, y, z);
  }

  private boolean caught(Footing footing, int x, int y, int z) {
    for (var any : catches) {
      var held = 0;
      for (var cell = 0; cell < any.length; cell += 3)
        held |= footing.at(x + any[cell], y + any[cell + 1], z + any[cell + 2]);
      if ((held & CellCode.HOLDS) == 0) return false;
    }
    return true;
  }

  /** Gathers needs along a flight. */
  static final class Builder {
    private final Map<BlockPos, Boolean> clear = new LinkedHashMap<>();
    private final Set<BlockPos> water = new LinkedHashSet<>();
    private final Set<List<BlockPos>> catches = new LinkedHashSet<>();

    Builder all(Builder other) {
      other.clear.forEach((cell, allowed) -> clear.merge(cell, allowed, Boolean::logicalAnd));
      water.addAll(other.water);
      catches.addAll(other.catches);
      return this;
    }

    /** A body standing or flying at {@code feet} touches nothing but, perhaps, slabs under it. */
    Builder body(Vec3 feet) {
      Capsule.within(
          feet,
          cell -> {
            clear.merge(cell, feet.y() >= cell.y() + 0.5, Boolean::logicalAnd);
            return true;
          });
      return this;
    }

    Builder along(Vec3 from, Vec3 to) {
      for (var fraction = 0.25; fraction <= 1; fraction += 0.25)
        body(from.plus(to.minus(from).scale(fraction)));
      return this;
    }

    Builder swum(Vec3 from, Vec3 to) {
      var gap = to.minus(from);
      var parts = Math.max(1, (int) Math.ceil(from.distance(to) / 0.2));
      IntStream.rangeClosed(0, parts)
          .mapToObj(part -> from.plus(gap.scale((double) part / parts)))
          .forEach(point -> {
            water.add(BlockPos.of(point));
            body(point);
          });
      return this;
    }

    /** Something under the body's footprint holds it up. */
    Builder caught(Vec3 feet) {
      catches.add(underfoot(feet));
      return this;
    }

    /** The whole of the body's footprint is held up. */
    Builder supported(Vec3 feet) {
      for (var cell : underfoot(feet)) catches.add(List.of(cell));
      return this;
    }

    Sweep build() {
      return new Sweep(this);
    }
  }

  /** The cells a body's feet overlap just below it. */
  static List<BlockPos> underfoot(Vec3 feet) {
    var low = BlockPos.of(feet.plus(-Capsule.REACH, -0.01, -Capsule.REACH));
    var high = BlockPos.of(feet.plus(Capsule.REACH, -0.01, Capsule.REACH));
    var cells = new ArrayList<BlockPos>();
    for (var x = low.x(); x <= high.x(); x++)
      for (var z = low.z(); z <= high.z(); z++) cells.add(new BlockPos(x, low.y(), z));
    return List.copyOf(cells);
  }
}
