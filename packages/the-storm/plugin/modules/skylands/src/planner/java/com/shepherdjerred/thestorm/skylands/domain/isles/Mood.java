package com.shepherdjerred.thestorm.skylands.domain.isles;

/** Small islands come in local characters, so the sky does not look the same everywhere. */
enum Mood {
  ISLES(.22, new Build(.5, 1, .1), new Mix(.70, .12, .18)),
  SHATTER(.3, new Build(.85, 4, .5), new Mix(.70, .14, .12)),
  STACK(.72, new Build(.4, 2, .1), new Mix(.86, .08, .06)),
  PEAKS(.12, new Build(1, 1, .1), new Mix(.22, .50, .18));

  /**
   * @param depth how far the rock reaches down, as a share of the radius
   * @param shards loose rocks around each island
   * @param arches chance of a stone arch back to the island it grew from
   */
  private record Build(double depth, int shards, double arches) {}

  /** Shares of flat islands, peaks and craters. The rest are spires. */
  private record Mix(double mesa, double peak, double crater) {}

  /** Chance that an island lies above or below the one it grew from. */
  final double stack;

  final double depth;
  final int shards;
  final double arches;
  final double mesa;
  final double peak;
  final double crater;

  Mood(double stack, Build build, Mix mix) {
    this.stack = stack;
    depth = build.depth();
    shards = build.shards();
    arches = build.arches();
    mesa = mix.mesa();
    peak = mix.mesa() + mix.peak();
    crater = mix.mesa() + mix.peak() + mix.crater();
  }

  static Mood at(Noise noise, double x, double z) {
    var a = noise.at(x / 620 + 40, z / 620 - 13, 21);
    var b = noise.at(x / 560 - 71, z / 560 + 22, 22);
    if (Math.abs(a) < .13 && Math.abs(b) < .5) return SHATTER;
    if (a > 0) return b > .28 ? STACK : ISLES;
    if (b > .42) return PEAKS;
    return b < -.38 ? STACK : SHATTER;
  }
}
