package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.IntStream;
import java.util.stream.Stream;

/**
 * Where bots stand that wait together for somewhere to come within reach. If all made for the
 * nearest place to it they would push each other off it for as long as they waited, so each has a
 * cell of its own about there, and keeps it. Any thread may ask.
 */
final class Stands {
  /** How far from the nearest place a bot may stand. */
  private static final int ABOUT = 5;

  /** A nearest place that has moved no further than this is still the one it stands by. */
  private static final double SAME = 8;

  /** Nearer than this two bodies are in each other's way. */
  private static final double CROWDED = 2;

  /** How long a bot that does not ask keeps its cell. */
  private static final long KEPT_TICKS = 100;

  private record Stand(BlockPos cell, long tick) {}

  private final Map<CombatantId, Stand> stands = new HashMap<>();

  /**
   * Where {@code bot} is to wait.
   *
   * @param nearest the nearest place to where it would go
   * @param around everywhere it can get to
   */
  synchronized BlockPos take(CombatantId bot, BlockPos nearest, Reach around, long tick) {
    stands.values().removeIf(stand -> tick - stand.tick() > KEPT_TICKS);
    var cell =
        Optional.ofNullable(stands.get(bot))
            .map(Stand::cell)
            .filter(now -> unhurt(around, now) && apart(now, nearest) <= SAME)
            .orElseGet(() -> free(bot, nearest, around));
    stands.put(bot, new Stand(cell, tick));
    return cell;
  }

  private BlockPos free(CombatantId bot, BlockPos nearest, Reach around) {
    var friends =
        stands.entrySet().stream()
            .filter(stand -> !stand.getKey().equals(bot))
            .map(stand -> stand.getValue().cell())
            .toList();
    return about(nearest)
        .filter(cell -> unhurt(around, cell) && !friends.contains(cell))
        .min(
            Comparator.comparingLong((BlockPos cell) -> crowd(friends, cell))
                .thenComparingDouble(cell -> apart(cell, nearest)))
        .orElse(nearest);
  }

  private static long crowd(List<BlockPos> friends, BlockPos cell) {
    return friends.stream().filter(friend -> apart(friend, cell) < CROWDED).count();
  }

  /** No more than a step up or down: a hole beside it may be one to be stuck in. */
  private static Stream<BlockPos> about(BlockPos nearest) {
    var side = 2 * ABOUT + 1;
    return IntStream.range(0, 3 * side * side)
        .mapToObj(
            n -> nearest.offset(n % side - ABOUT, n / (side * side) - 1, n / side % side - ABOUT));
  }

  private static boolean unhurt(Reach around, BlockPos cell) {
    return around.harm(cell).filter(harm -> harm == 0).isPresent();
  }

  private static double apart(BlockPos one, BlockPos other) {
    return one.feet().distance(other.feet());
  }
}
