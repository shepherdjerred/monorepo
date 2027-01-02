package com.shepherdjerred.thestorm.war.domain;

import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * The charge a sapper carries. It lights the fuse beside an enemy and blows up with it. It neither
 * lights the fuse nor lets it burn out with more friends than enemies in reach: then it puts it
 * out, and may light it again.
 */
public final class Charge {

  /** How close to an enemy a sapper gets before it lights its fuse. */
  public static final double BESIDE = 3;

  /** What became of a charge over a moment. */
  public enum Change {
    /** It is not lit. */
    NONE,
    LIT,
    BURNING,
    PUT_OUT,
    BLOWN
  }

  private final double fuse;
  private double left;
  private boolean burning;

  /** An unlit charge whose fuse burns for {@code fuse} seconds. */
  public Charge(double fuse) {
    this.fuse = fuse;
  }

  public boolean burning() {
    return burning;
  }

  /**
   * Moves on by {@code seconds}.
   *
   * @param beside whether an enemy is within {@link #BESIDE}
   * @param toll whom it would catch besides its sapper
   */
  public Change step(BooleanSupplier beside, Supplier<Toll> toll, double seconds) {
    if (!burning) {
      if (!beside.getAsBoolean() || !toll.get().worthIt()) return Change.NONE;
      burning = true;
      left = fuse;
      return Change.LIT;
    }
    if (left > seconds) {
      left -= seconds;
      return Change.BURNING;
    }
    burning = false;
    return toll.get().worthIt() ? Change.BLOWN : Change.PUT_OUT;
  }
}
