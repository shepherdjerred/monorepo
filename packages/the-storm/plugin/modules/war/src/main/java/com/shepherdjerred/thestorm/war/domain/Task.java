package com.shepherdjerred.thestorm.war.domain;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * What some of a squad do now to carry out its order.
 *
 * @param order the squad's order
 * @param job what these automatons do
 * @param tile where they do it
 * @param bots which ones, the fallen among them too: they find it waiting when they come back
 */
public record Task(Aim order, Job job, Tile tile, List<UUID> bots) {

  /** The four things a squad can be told. */
  public enum Job {
    /** Go and take a chunk. */
    TAKE,
    /** Hold a chunk. */
    HOLD,
    /** Go along with a player. */
    STAY,
    /** Come together. */
    REGROUP
  }

  /**
   * A squad's order.
   *
   * @param squad which squad's
   * @param job what it is to do
   * @param tile the chunk to do it in
   * @param leader the player it goes along with, while there is one to follow
   */
  public record Aim(int squad, Job job, Tile tile, Optional<UUID> leader) {

    public Aim(int squad, Job job, Tile tile) {
      this(squad, job, tile, Optional.empty());
    }
  }

  public Task {
    bots = List.copyOf(bots);
    if (bots.isEmpty()) throw new IllegalArgumentException("a task for nobody");
  }

  /** The chunk they are to go into from here, when they are gathering to take one. */
  public Optional<Tile> facing() {
    return order.job() == Job.TAKE && job == Job.REGROUP
        ? Optional.of(order.tile())
        : Optional.empty();
  }

  /** Whether {@code side} goes there to take the ground, rather than to stand on it. */
  public boolean assault(Conquest conquest, Side side) {
    return job == Job.TAKE || (job == Job.STAY && !conquest.holds(side, tile));
  }
}
