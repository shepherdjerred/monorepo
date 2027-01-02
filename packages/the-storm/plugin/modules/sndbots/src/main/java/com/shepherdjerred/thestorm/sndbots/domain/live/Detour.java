package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import java.util.List;
import java.util.Optional;

/**
 * Making for an errand's end by whatever way there is, since the planned way is no use. It is over
 * once the automaton is nearer the end than where it began, as by then it is past whatever was in
 * the way. If it comes no nearer for too long there may be no way at all, and it goes to wait at
 * the nearest place it has come across rather than wander the map. Nor does it wander at all when
 * there is no way out of where the end is, and so most likely none in.
 */
final class Detour {
  /** How long to look for a way round: more than the longest walls tried take. */
  private static final long PATIENCE_TICKS = 1200;

  /** How long to wait at most between looks at whether there is a way after all. */
  private static final long WAIT_TICKS = 200;

  /** And at least, however much the ground changes. */
  private static final long RESPITE_TICKS = 20;

  private static final double PROGRESS = 5;

  /** An end that has moved further than this is another errand. */
  private static final double ELSEWHERE = 24;

  /** The same while waiting: the nearest place to wait has changed. */
  private static final double ASIDE = 8;

  /** How far round where it waits and the end the ground matters. */
  private static final int NEIGHBOURHOOD = 8;

  /**
   * A wait for a way to open.
   *
   * @param retry when to look again in any case
   * @param looked when it last did
   * @param revision of the blocks then
   */
  private record Wait(long retry, long looked, long revision) {}

  private Vec3 end;
  private final double away;
  private final long until;
  private final boolean sealed;
  private Optional<BlockPos> nearest = Optional.empty();
  private Optional<Wait> wait = Optional.empty();

  Detour(Vec3 end, Pilot.Scene scene, boolean sealed) {
    this.end = end;
    this.sealed = sealed;
    away = scene.self().pos().distance(end);
    until = scene.tick() + (sealed ? 0 : PATIENCE_TICKS);
  }

  boolean over(Vec3 endNow, Vec3 feet) {
    return end.distance(endNow) > ELSEWHERE
        || (wait.isEmpty() && feet.distance(endNow) < away - PROGRESS);
  }

  /** Whether it is waiting for an end that has since moved some way, to {@code endNow}. */
  boolean strayed(Vec3 endNow) {
    return wait.isPresent() && end.distance(endNow) > ASIDE;
  }

  /** Goes on waiting, as nobody can get to where the end is now either. */
  void follows(Vec3 endNow) {
    end = endNow;
  }

  /** Whether it waits though there may be a way: no search has seen all of where it can go. */
  boolean baffled() {
    return wait.isPresent() && !sealed;
  }

  /** Takes note of a place it can get to. */
  void note(BlockPos cell) {
    if (nearest.filter(known -> known.feet().distance(end) <= cell.feet().distance(end)).isEmpty())
      nearest = Optional.of(cell);
  }

  /** Where to wait, unless it is time to look for a way to the end. */
  Optional<BlockPos> waitingAt(Pilot.Scene scene) {
    return wait.isPresent() && !due(scene) ? nearest : Optional.empty();
  }

  /** Whether it is waiting, and it is time to see whether it still has to. */
  boolean due(Pilot.Scene scene) {
    return wait.filter(now ->
            scene.tick() >= now.retry()
                || (scene.tick() >= now.looked() + RESPITE_TICKS
                    && changed(scene.blocks(), now.revision())))
        .isPresent();
  }

  private boolean changed(BlockView blocks, long revision) {
    var around = Stretch.of(List.of(nearest.orElseThrow(), Starts.base(end)));
    var margin = NEIGHBOURHOOD;
    return blocks.changedSince(
        revision,
        around.low().offset(-margin, -margin, -margin),
        around.high().offset(margin, margin, margin));
  }

  /** After a look that found no way: whether to go and wait. */
  boolean givesUp(Pilot.Scene scene) {
    if (nearest.isEmpty() || (wait.isEmpty() && scene.tick() < until)) return false;
    waits(scene, WAIT_TICKS);
    return true;
  }

  /**
   * On the way to where it waits, {@code ticks} off: there it looks again at once, as there may be
   * somewhere nearer still, or from the edge of a roof a fall may be the way on.
   */
  void arrivesIn(Pilot.Scene scene, double ticks) {
    waits(scene, Math.max(RESPITE_TICKS, (long) Math.ceil(ticks)));
  }

  private void waits(Pilot.Scene scene, long ticks) {
    wait =
        Optional.of(
            new Wait(
                scene.tick() + Math.min(ticks, WAIT_TICKS),
                scene.tick(),
                scene.blocks().revision()));
  }
}
