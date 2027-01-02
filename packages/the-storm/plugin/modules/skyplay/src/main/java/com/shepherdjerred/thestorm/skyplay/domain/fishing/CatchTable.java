package com.shepherdjerred.thestorm.skyplay.domain.fishing;

import com.shepherdjerred.thestorm.skyplay.domain.fishing.FishingConfig.Catch;
import java.util.List;
import java.util.random.RandomGenerator;

/** Draws what comes up. */
public final class CatchTable {

  private final List<Catch> catches;
  private final double luck;

  public CatchTable(FishingConfig config) {
    this.catches = config.catches();
    this.luck = config.luck();
  }

  /** A catch for a rod with {@code level} of Luck of the Sea. */
  public Catch draw(int level, RandomGenerator random) {
    var left =
        random.nextDouble() * catches.stream().mapToDouble(each -> weight(each, level)).sum();
    for (var each : catches) {
      left -= weight(each, level);
      if (left < 0) {
        return each;
      }
    }
    // Rounding can leave a sliver past the last weight.
    return catches.getLast();
  }

  /** How many of {@code caught} come up. */
  public static int amount(Catch caught, RandomGenerator random) {
    return 1 + random.nextInt(caught.most());
  }

  private double weight(Catch each, int level) {
    return each.treasure() ? each.weight() * (1 + luck * level) : each.weight();
  }
}
