package com.shepherdjerred.thestorm.sndbots.sim;

import java.util.List;
import java.util.UUID;

/**
 * What a {@link SimBattle} has come to so far.
 *
 * @param thinkNanos how long planning took
 */
public record Tally(Trouble trouble, Mileage mileage, long thinkNanos) {

  /**
   * How fighters failed to get anywhere.
   *
   * @param stuckTicks how long fighters with somewhere to go got nowhere, all of them together
   * @param frozen how often one stood stock still for 8 s with somewhere to go
   * @param rescued who was moved to walkable ground, as the server teleports a stuck bot, in order
   */
  public record Trouble(long stuckTicks, int frozen, List<UUID> rescued) {}

  /**
   * How far fighters went on their way somewhere, in blocks.
   *
   * @param walked how far they walked
   * @param shortest how far it would have been by the shortest way
   */
  public record Mileage(double walked, double shortest) {}
}
