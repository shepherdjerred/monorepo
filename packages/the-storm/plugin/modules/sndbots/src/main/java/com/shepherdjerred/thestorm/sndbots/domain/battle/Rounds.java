package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;

/**
 * Which of a battlefield's chunks to look over next, for changes nobody reported. Those near bots
 * are looked over about every two seconds and the rest twice a minute, never more than {@link
 * #PER_TURN} at a time. One place a turn is kept for the rest, which bots may be about to enter.
 */
public final class Rounds {

  /** How many chunks a turn covers at most. */
  public static final int PER_TURN = 3;

  private static final long NEAR_TICKS = 40;
  private static final long FAR_TICKS = 600;
  private static final long NEVER = -FAR_TICKS;

  private final Map<Cell, Long> seen = new LinkedHashMap<>();

  public Rounds(Collection<Cell> chunks) {
    chunks.forEach(chunk -> seen.put(chunk, NEVER));
  }

  /** The chunks to look over at {@code tick}, when bots are in {@code occupied}. */
  public List<Cell> next(Set<Cell> occupied, long tick) {
    var close = due(tick - NEAR_TICKS, occupied, true).limit(PER_TURN - 1L).toList();
    var far = due(tick - FAR_TICKS, occupied, false).limit((long) PER_TURN - close.size()).toList();
    var turn = Stream.concat(close.stream(), far.stream()).toList();
    turn.forEach(chunk -> seen.put(chunk, tick));
    return turn;
  }

  /** The chunks near bots, or not, last seen at {@code before} or earlier, longest ago first. */
  private Stream<Cell> due(long before, Set<Cell> occupied, boolean close) {
    return seen.entrySet().stream()
        .filter(entry -> entry.getValue() <= before && near(entry.getKey(), occupied) == close)
        .sorted(Map.Entry.comparingByValue())
        .map(Map.Entry::getKey);
  }

  /** Whether a bot is in {@code chunk} or one beside it. */
  private static boolean near(Cell chunk, Set<Cell> occupied) {
    for (var x = chunk.x() - 1; x <= chunk.x() + 1; x++) {
      for (var z = chunk.z() - 1; z <= chunk.z() + 1; z++) {
        if (occupied.contains(new Cell(x, z))) return true;
      }
    }
    return false;
  }
}
