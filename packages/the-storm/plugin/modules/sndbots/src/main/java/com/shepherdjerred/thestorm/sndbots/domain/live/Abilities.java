package com.shepherdjerred.thestorm.sndbots.domain.live;

import java.util.Optional;
import java.util.function.Supplier;

/**
 * What a body can do.
 *
 * @param pace how fast it goes
 * @param injury how much falling it puts up with
 * @param work what it can dig and build, if it may at all
 */
public record Abilities(Pace pace, Injury injury, Optional<BlockWork> work) {

  /**
   * How much harm a path may do.
   *
   * @param most the most health all the falls of one path may take
   * @param ticksPerHealth how long a way round is worth taking to save one point
   */
  public record Injury(int most, float ticksPerHealth) {
    public static final Injury NONE = new Injury(0, 0);

    public Injury {
      if (most < 0 || !(ticksPerHealth >= 0)) throw new IllegalArgumentException("bad injury");
    }
  }

  /** On foot, and never hurt. */
  public static final Abilities ON_FOOT =
      new Abilities(Pace.WALKING, Injury.NONE, Optional.empty());

  public Abilities with(BlockWork tools) {
    return with(() -> Optional.of(tools));
  }

  /** The same with whatever {@code tools} gives. */
  Abilities with(Supplier<Optional<BlockWork>> tools) {
    return new Abilities(pace, injury, tools.get());
  }
}
