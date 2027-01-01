package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import org.jspecify.annotations.Nullable;

/** The profile of the lands: hills, ranges, lakes, streams, bogs, pits and a broken coast. */
final class Mainland {
  /** Height of one ledge inside a pit. */
  private static final double STEP = 3.5;

  private final Noise noise;
  private final BiomeMap biomes;

  Mainland(Noise noise, BiomeMap biomes) {
    this.noise = noise;
    this.biomes = biomes;
  }

  /**
   * @param r how near the coast, 1 at the edge
   * @param hold how firmly a structure owns the ground, which keeps pits and peaks away
   */
  record At(int x, int z, double r, double hold) {}

  /** One column, measured once and then read by each part of the shape. */
  private final class Column {
    final Island i;
    final At at;
    final double t;
    final double o;

    /** How far inside the coast, and how far from the middle: both 1 in open country. */
    final double inner;

    final double middle;
    final double basin;
    final double brook;
    final double hole;
    final double fine;
    final double ledge;
    final boolean boggy;

    Column(Island i, At at) {
      this.i = i;
      this.at = at;
      t = 1 - at.r();
      o = i.offset();
      inner = smooth((t - .07) * 7);
      middle = smooth((Math.hypot(at.x() - i.x, at.z() - i.z) - 45) / 60);
      hole = wave(85.0, 33);
      basin = wave(130.0, 38);
      brook = Math.abs(wave(150.0, 42));
      fine = wave(15.0, 35);
      ledge = wave(8.0, 45);
      boggy = i.biomes.stream().anyMatch(IsleBiome::boggy);
    }

    /** Noise whose hills are about this many blocks wide. */
    double wave(double width, int salt) {
      return noise.at(at.x() / width + o, at.z() / width, salt);
    }

    /** 1 where a mountain range stands. */
    double range() {
      return smooth((wave(210.0, 36) - .02) * 2.6);
    }

    double peaks(double range) {
      var ridge = 1 - Math.abs(wave(118.0, 37));
      var spur = 1 - Math.abs(wave(47.0, 44));
      return range
          * (Math.pow(ridge, 1.7) * .8 + .2 * ridge * spur)
          * i.height
          * (.9 + .1 * fine)
          * inner
          * middle
          * smooth((.56 - hole + at.hold()) * 5);
    }

    double dry() {
      return smooth((.46 - hole) * 8);
    }

    double stream(double flat) {
      return smooth((.05 - brook) * 34) * smooth((flat - .35) * 3) * (i.lava ? 0 : 1);
    }

    double bog(double dry) {
      if (!boggy) return 0;
      var p = biomes.patch(i, at.x(), at.z());
      return p.biome().boggy() ? smooth(p.border() / 16) * inner * dry : 0;
    }

    /**
     * The rim climbs and dips along the coast. Near water it only climbs, so nothing can drain over
     * the edge.
     */
    double rim() {
      if (inner >= 1) return 0;
      var wave = 9 * wave(140.0, 48) + 3 * wave(42.0, 49);
      if (wave < 0) {
        wave *=
            boggy
                ? 0
                : (1 - smooth((-.16 - basin) * 6)) * (i.lava ? 1 : 1 - smooth((.14 - brook) * 12));
      }
      return wave * Math.min(1, i.r / 110) * Math.pow(1 - inner, 1.5) * (1 - at.hold());
    }

    /** Where a piece of the coast has slid down. */
    double slump() {
      if (inner >= 1 || t >= .1) return 0;
      return 4.5
          * smooth((wave(27.0, 50) - .22) * 6)
          * (1 - smooth((t - .03) * 16))
          * (1 - at.hold());
    }

    /**
     * Thin at the rim and thickening inward, with broken ledges, so coasts slope under instead of
     * ending in a wall.
     */
    double under() {
      var rough = .3 + .75 * Math.pow(1 - Math.abs(wave(44.0, 39)), 2.2);
      return 2.5
          + 5 * smooth(t * 7)
          + i.depth * Math.pow(t, .62) * 1.12 * rough
          + fine * 2
          + ledge * 3.4 * smooth(t * 12);
    }

    /** How far the ground has fallen in, in ledges. */
    double fall(double pit) {
      var deep = pit * (6 + 15 * smooth(.5 + wave(70.0, 51)));
      var q = (deep + ledge * 1.6) / STEP;
      return Math.max(0, (Math.floor(q) + smooth((q - Math.floor(q)) * 2.2)) * STEP);
    }
  }

  /** The column, or null where a pit has opened right through. */
  Span.@Nullable Layer layer(Island i, At at) {
    var c = new Column(i, at);
    // The ground sinks in ledges and the rock below thins out before it opens, and one side always
    // falls in further.
    var open = c.hole - 1.2 * at.hold() - .8 * (1 - c.inner * c.middle);
    if (open > .6) return null;
    var dry = c.dry();
    var range = c.range();
    var flat = c.inner * c.middle * dry * (1 - range);
    var bowl = smooth((-.34 - c.basin) * 5) * flat;
    var stream = c.stream(flat);
    var bog = c.bog(dry);
    var rim = c.rim();
    var slump = c.slump();
    var hills = .5 + .5 * c.wave(60.0, 34);
    var top =
        i.y
            + 3
            + 3 * smooth(c.t * 14)
            + hills * 9 * smooth(c.t * 6)
            + c.fine * .8
            + c.peaks(range)
            + rim
            - slump;
    if (bog > 0) top = lerp(top, i.y + 1.1 + 1.7 * c.wave(17.0, 43), bog);
    top = lerp(top, i.y - 7, bowl);
    top = Math.min(top, lerp(top, i.y - 2.5, stream));
    var floor = i.y - c.under() + rim - slump * .7;
    var pit = smooth((open - .45) / .15);
    if (pit > 0) {
      top -= c.fall(pit);
      floor = Math.min(top - 3, lerp(floor, top - 4, pit * pit));
    }
    var level = (int) Math.round(i.y + 1);
    var ground = (int) Math.round(top);
    var wet = Math.max(Math.max(bowl, stream), bog) > .05 && ground < level;
    return new Span.Layer((int) Math.round(floor), ground, wet ? level : Span.DRY);
  }
}
