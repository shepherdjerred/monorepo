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
   */
  public record Troops(int bots, List<UUID> named) {

    public Troops {
      named = List.copyOf(named);
      if (bots < 1) {
        throw new IllegalArgumentException("an order needs at least one bot: " + bots);
      }
      if (!named.isEmpty() && named.size() != bots) {
        throw new IllegalArgumentException(bots + " bots, but " + named.size() + " named");
      }
    }

    public static Troops any(int bots) {
      return new Troops(bots, List.of());
    }

    public static Troops of(List<UUID> named) {
      return new Troops(named.size(), named);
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
