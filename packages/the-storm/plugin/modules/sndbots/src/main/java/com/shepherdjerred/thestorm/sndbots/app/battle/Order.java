package com.shepherdjerred.thestorm.sndbots.app.battle;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * What a side wants done with one chunk.
 *
 * @param ground which chunk
 * @param troops who it is for
 * @param assault whether they go to take it, rather than to hold it
 * @param beside who or what in the chunk they keep close to, if anything
 */
public record Order(Ground ground, Troops troops, boolean assault, Optional<Spot> beside) {

  /**
   * A chunk to go to.
   *
   * @param cell the chunk
   * @param watch what those in it keep an eye on
   */
  public record Ground(Cell cell, Spot watch) {}

  /**
   * Who an order is for: so many bots, whichever are best placed, or the ones it names.
   *
   * @param bots how many
   * @param named which ones; empty when any will do. Those without a living body are passed over,
   *     so a bot can have its orders before it spawns
   * @param leader the player the bots named go along with, wherever they are in the chunk or out of
   *     it; the chunk then only says what to keep an eye on. They stay beside and behind their
   *     leader and out of the way of their aim
   */
  public record Troops(int bots, List<UUID> named, Optional<UUID> leader) {

    public Troops {
      named = List.copyOf(named);
      if (bots < 1) {
        throw new IllegalArgumentException("an order needs at least one bot: " + bots);
      }
      if (!named.isEmpty() && named.size() != bots) {
        throw new IllegalArgumentException(bots + " bots, but " + named.size() + " named");
      }
      if (leader.isPresent() && named.isEmpty()) {
        throw new IllegalArgumentException("a leader of nobody in particular");
      }
    }

    public static Troops any(int bots) {
      return new Troops(bots, List.of(), Optional.empty());
    }

    public static Troops of(List<UUID> named) {
      return new Troops(named.size(), named, Optional.empty());
    }

    /** These bots, going along with the player {@code leader}. */
    public static Troops behind(UUID leader, List<UUID> named) {
      return new Troops(named.size(), named, Optional.of(leader));
    }
  }

  /** An order for {@code bots} bots, whichever are best placed. */
  public Order(Ground ground, int bots, boolean assault, Optional<Spot> beside) {
    this(ground, Troops.any(bots), assault, beside);
  }

  public int bots() {
    return troops.bots();
  }

  public Cell cell() {
    return ground.cell();
  }

  public Spot watch() {
    return ground.watch();
  }
}
