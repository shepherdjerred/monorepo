package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;

/** The profile of every island that is not a land. */
final class SmallIsle {
  private final Noise noise;

  SmallIsle(Noise noise) {
    this.noise = noise;
  }

  /** One column, measured once and then read by each part of the shape. */
  private final class Column {
    final Island i;
    final int x;
    final int z;
    final double r;
    final double t;
    final double o;

    /** Position along the island's length and across it, -1..1. */
    final double along;

    final double across;
    final double hills;
    final double fine;
    final double ridge;
    final double lip;

    Column(Island i, int x, int z, double r) {
      this.i = i;
      this.x = x;
      this.z = z;
      this.r = r;
      t = 1 - r;
      o = i.offset();
      along = ((x - i.x) * i.cos + (z - i.z) * i.sin) / i.r;
      across = (-(x - i.x) * i.sin + (z - i.z) * i.cos) * i.elong / i.r;
      hills = noise.at(x / 34.0 + o, z / 34.0, 5);
      fine = noise.at(x / 11.0 + o, z / 11.0, 6);
      ridge = 1 - Math.abs(noise.at(x / 26.0 + o, z / 26.0, 7));
      lip = smooth(t * 5);
    }

    double rise() {
      return switch (i.shape) {
        case RIDGE ->
            lip * 2 + i.height * Math.pow(t, 1.15) * (.35 + .8 * ridge) + fine * 1.5 * lip;
        case SLAB -> i.height * along + lip * (3 + 2 * hills) + fine * lip;
        case SPLIT ->
            lip * (i.height - 3 - i.r * .04) * (.55 + .5 * hills)
                + fine * 1.2 * lip
                + (across > 0 ? 3 + i.r * .05 : 0) * lip;
        case CRESCENT, MESA -> lip * i.height * (.55 + .55 * hills) + fine * 1.2 * lip;
        case PEAK -> i.height * Math.pow(t, 1.55) * (.55 + .6 * ridge) + fine * 2.2 * lip;
        case CRATER ->
            i.height * Math.exp(-Math.pow((r - .72) / .15, 2))
                + (r < .6 ? -9 * smooth((.6 - r) * 3) : 0)
                + fine * lip;
        case SPIRE -> i.height * Math.pow(t, .85) * (.8 + .3 * ridge);
        case SHARD -> i.height * lip + fine;
        case LAND -> throw new IllegalStateException("A land is not a small island");
      };
    }

    /**
     * Four kinds of underside, so neighbours do not all end in the same point: a cone, a plate,
     * twin roots, and a lean to one side.
     */
    double body() {
      var plain = i.shape == Shape.SPIRE || i.shape == Shape.SHARD;
      var rough = .42 + .62 * Math.pow(ridge, 2.2);
      return switch (plain ? 0 : (int) (i.seed >>> 22 & 3)) {
        case 1 -> Math.pow(t, .3) * .5 * (.7 + .4 * rough);
        case 2 -> {
          var wide = 8 + i.r * .35;
          var split = noise.at(x / wide + o, z / wide, 9);
          yield Math.pow(t, .5) * (.3 + .7 * smooth(.5 + 1.3 * split));
        }
        case 3 -> Math.pow(t, .62) * rough * (1 + .55 * along);
        default -> Math.pow(t, i.shape == Shape.SPIRE ? .9 : .62) * rough;
      };
    }

    /** The cleft through the middle of a split island, 1 at its deepest. */
    double cleft() {
      var off = Math.abs(across + .22 * noise.at(along * 2.2 + o, 7, 9)) * i.r / i.elong;
      return 1 - smooth((off - 1.5 - i.r * .045) / 2.5);
    }
  }

  Span.Layer layer(Island i, int x, int z, double r) {
    var at = new Column(i, x, z, r);
    var top = i.y + at.rise();
    var flooded = i.shape == Shape.CRATER && r < .6 && top < i.y - 1;
    var under = Math.max(2, i.depth * at.body() + at.fine * 2 + 2.5);
    var bottom = i.y - under + (i.shape == Shape.SLAB ? i.height * at.along : 0);
    if (i.shape == Shape.SPLIT) {
      top = lerp(top, bottom + Math.max(2, (i.y - bottom) * .4), at.cleft());
    }
    return new Span.Layer(
        (int) Math.round(Math.min(bottom, top - 1)),
        (int) Math.round(top),
        flooded ? (int) Math.round(i.y - 1) : Span.DRY);
  }
}
