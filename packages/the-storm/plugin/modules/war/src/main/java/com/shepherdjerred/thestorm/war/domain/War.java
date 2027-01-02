package com.shepherdjerred.thestorm.war.domain;

import java.util.List;
import java.util.Map;
import java.util.Optional;

/** A war's state: the ground, both armies and the clock. */
public final class War {

  /** How a war ended. */
  public enum Ending {
    /** The attackers hold enough of the town. */
    CONQUERED(Side.ATTACKERS),
    /** The attackers have no automatons left. */
    ROUTED(Side.DEFENDERS),
    /** The defenders have no automatons left. */
    OVERRUN(Side.ATTACKERS),
    /** The town held until the clock ran out. */
    HELD(Side.DEFENDERS);

    private final Side winner;

    Ending(Side winner) {
      this.winner = winner;
    }

    public Side winner() {
      return winner;
    }
  }

  private final Conquest conquest;
  private final Army attackers;
  private final Army defenders;
  private double secondsLeft;
  private double seconds;

  public War(Conquest conquest, Army attackers, Army defenders, double seconds) {
    this.conquest = conquest;
    this.attackers = attackers;
    this.defenders = defenders;
    this.secondsLeft = seconds;
  }

  public Conquest conquest() {
    return conquest;
  }

  public Army army(Side side) {
    return side == Side.ATTACKERS ? attackers : defenders;
  }

  public double secondsLeft() {
    return Math.max(0, secondsLeft);
  }

  /** How long the war has lasted. */
  public double seconds() {
    return seconds;
  }

  public List<Conquest.Capture> advance(Map<Tile, Headcount> standing, double seconds) {
    if (seconds < 0) throw new IllegalArgumentException("time cannot run back: " + seconds);
    secondsLeft -= seconds;
    this.seconds += seconds;
    return conquest.advance(standing, seconds);
  }

  /**
   * How the war has ended, if it has. A side without automatons has lost, whatever players it has;
   * when both run out at once the town stands. Defenders who never had any, as in a drill, can only
   * lose the ground.
   */
  public Optional<Ending> ending() {
    if (conquest.conquered()) return Optional.of(Ending.CONQUERED);
    if (army(Side.ATTACKERS).left() == 0) return Optional.of(Ending.ROUTED);
    var defending = army(Side.DEFENDERS);
    if (defending.size() > 0 && defending.left() == 0) return Optional.of(Ending.OVERRUN);
    if (secondsLeft <= 0) return Optional.of(Ending.HELD);
    return Optional.empty();
  }
}
