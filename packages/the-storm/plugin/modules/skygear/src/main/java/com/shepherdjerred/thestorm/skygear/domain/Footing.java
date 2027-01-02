package com.shepherdjerred.thestorm.skygear.domain;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;

/**
 * The last places one player stood safely, newest first. Several are kept because the newest may be
 * gone by the time it is needed: a bridge rolled up, a ledge mined away.
 */
public final class Footing {

  static final int KEPT = 8;

  /** Steps closer than this replace each other, so a short walk does not push out every spot. */
  static final int APART = 4;

  private final Deque<Cell> spots = new ArrayDeque<>();
  private String world = "";

  /** The player stood safely with their feet in {@code feet}. */
  public void stood(String where, Cell feet) {
    if (!world.equals(where)) {
      world = where;
      spots.clear();
    }
    var newest = spots.pollFirst();
    var before = spots.peekFirst();
    if (newest != null && (before == null || newest.distance(before) >= APART)) {
      spots.addFirst(newest);
    }
    spots.addFirst(feet);
    while (spots.size() > KEPT) {
      spots.removeLast();
    }
  }

  /** The safe places in {@code where}, newest first. */
  public List<Cell> in(String where) {
    return world.equals(where) ? List.copyOf(spots) : List.of();
  }
}
