package com.shepherdjerred.thestorm.sndbots.app.battle;

import java.util.Optional;

/**
 * What a side wants done with one chunk.
 *
 * @param ground which chunk
 * @param bots how many bots it gets
 * @param assault whether they go to take it, rather than to hold it
 * @param beside who or what in the chunk they keep close to, if anything
 */
public record Order(Ground ground, int bots, boolean assault, Optional<Spot> beside) {

  /**
   * A chunk to go to.
   *
   * @param cell the chunk
   * @param watch what those in it keep an eye on
   */
  public record Ground(Cell cell, Spot watch) {}

  public Order {
    if (bots < 1) {
      throw new IllegalArgumentException("an order needs at least one bot: " + bots);
    }
  }

  public Cell cell() {
    return ground.cell();
  }

  public Spot watch() {
    return ground.watch();
  }
}
