package com.shepherdjerred.thestorm.discord.app;

import java.util.Optional;

/**
 * Ticket data the Discord relay sends the owner, without depending on the tickets module.
 *
 * @param id the ticket id
 * @param server which server it belongs to
 * @param category what it is about, for example {@code grief}
 * @param priority how urgent it is, for example {@code urgent}
 * @param reporter the reporter's name
 * @param text what happened, in the reporter's words
 * @param location where it was filed from, when captured
 */
public record TicketDetails(
    long id,
    String server,
    String category,
    String priority,
    String reporter,
    String text,
    Optional<Location> location) {

  /**
   * A block position in a named world.
   *
   * @param world the world name
   * @param x the block x
   * @param y the block y
   * @param z the block z
   */
  public record Location(String world, int x, int y, int z) {}
}
