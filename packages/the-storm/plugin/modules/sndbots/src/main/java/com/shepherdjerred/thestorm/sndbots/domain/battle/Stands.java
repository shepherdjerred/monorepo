package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Reach;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Planner;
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
  private static final int ABOUT = 6;

  /** A nearest place that has moved no further than this is still the one it stands by. */
  private static final double SAME = 9;

  /** Bots that hold a position push each other further apart than this. */
  private static final double CROWDED = Planner.COVER_ROOM;

  /** How long a bot that does not ask keeps its cell. */
  private static final long KEPT_TICKS = 100;

  /** How long what it waited for has to have been in reach before it leaves. */
  private static final long LATELY_TICKS = 40;

  private record Stand(BlockPos cell, long tick) {}

  /** To get to {@code end}, with the nearest place to it. */
  private record Wait(Vec3 end, BlockPos nearest, Reach around) {
    boolean unhurt(BlockPos cell) {
      return around.harm(cell).filter(harm -> harm == 0).isPresent();
    }
  }

  private final Map<CombatantId, Stand> stands = new HashMap<>();

  /**
   * Where {@code bot} is to wait, if it can get anywhere.
   *
   * @param end where it would go
   * @param around everywhere it can get to
   */
  synchronized Optional<BlockPos> take(CombatantId bot, Vec3 end, Reach around, long tick) {
    return around.nearest(end).map(nearest -> take(bot, new Wait(end, nearest, around), tick));
  }

  /** Where {@code bot} waited until a moment before {@code tick}, if it did. */
  synchronized Optional<BlockPos> lately(CombatantId bot, long tick) {
    return Optional.ofNullable(stands.get(bot))
        .filter(stand -> tick - stand.tick() <= LATELY_TICKS)
        .map(Stand::cell);
  }

  private BlockPos take(CombatantId bot, Wait wait, long tick) {
    stands.values().removeIf(stand -> tick - stand.tick() > KEPT_TICKS);
    var cell =
        Optional.ofNullable(stands.get(bot))
            .map(Stand::cell)
            .filter(now -> wait.unhurt(now) && apart(now, wait.nearest()) <= SAME)
            .orElseGet(() -> free(bot, wait));
    stands.put(bot, new Stand(cell, tick));
    return cell;
  }

  private BlockPos free(CombatantId bot, Wait wait) {
    var friends =
        stands.entrySet().stream()
            .filter(stand -> !stand.getKey().equals(bot))
            .map(stand -> stand.getValue().cell())
            .toList();
    return about(wait.nearest())
        .filter(cell -> wait.unhurt(cell) && !friends.contains(cell))
        .min(
            Comparator.comparingLong((BlockPos cell) -> crowd(friends, cell))
                .thenComparingDouble(cell -> cell.feet().distance(wait.end())))
        .orElseGet(wait::nearest);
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

  private static double apart(BlockPos one, BlockPos other) {
    return one.feet().distance(other.feet());
  }
}
