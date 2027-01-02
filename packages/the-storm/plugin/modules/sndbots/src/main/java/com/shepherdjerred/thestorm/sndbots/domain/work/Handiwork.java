package com.shepherdjerred.thestorm.sndbots.domain.work;

import com.shepherdjerred.thestorm.sndbots.domain.geom.AABB;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * One body's digging and building in one life. Breaking goes on for as long as it is told to every
 * tick, as a player holds the button down, and starts over whenever something stops it.
 *
 * @param <B> what blocks are told apart by
 */
public final class Handiwork<B> {

  /** How many blocks a life begins with. */
  public static final int SUPPLY = 16;

  /** How many a body can carry. */
  public static final int MOST = 64;

  /** How long a body waits after placing a block before it places another. */
  public static final int PLACE_TICKS = 4;

  /** How far from its eyes a body can work. */
  private static final double REACH = 4.5;

  /** A blow that sends a body up faster than this has knocked it away. */
  private static final double KNOCKED = 0.1;

  private static final int STAGES = 10;
  private static final int SOUND_EVERY = 4;

  /** The world as one body works on it. */
  public interface Site<B> {

    B at(BlockPos cell);

    /** Whether the block in {@code cell} can be broken and this body may. */
    boolean breakable(BlockPos cell);

    /** Takes the best tool in hand; says what share of the block it breaks each tick. */
    double wield(BlockPos cell);

    /** Strikes the block once. */
    void strike(BlockPos cell, boolean aloud);

    /** Shows a block {@code done} broken, from 0, which is whole, to 1. */
    void crack(BlockPos cell, double done);

    /** Takes the block away; false when that is forbidden. */
    boolean take(BlockPos cell);

    /** Whether a block would fit in {@code cell} and hold. */
    boolean fits(BlockPos cell);

    /** Puts a block there; false when that is forbidden. */
    boolean put(BlockPos cell);

    /** Takes up again what was in hand before the first {@link #wield}. */
    void rest();
  }

  /**
   * The body now.
   *
   * @param health all it has left
   * @param lift how fast it is going up
   */
  public record Body(Vec3 eye, double health, double lift) {}

  private record Dig<B>(BlockPos cell, B block, double done, int ticks) {
    Dig<B> further(double share) {
      return new Dig<>(cell, block, done + share, ticks + 1);
    }

    int stage() {
      return (int) (done * STAGES);
    }
  }

  private final Site<B> site;
  private Optional<Dig<B>> dig = Optional.empty();
  private double health;
  private long idleUntil = Long.MIN_VALUE;
  private final AtomicInteger blocks = new AtomicInteger(SUPPLY);

  public Handiwork(Site<B> site) {
    this.site = site;
  }

  /** How many blocks are left to place. Any thread may ask. */
  public int blocks() {
    return blocks.get();
  }

  /** Does what this tick's {@code commands} ask of it. */
  public void tick(Body body, List<BodyCommand> commands, long tick) {
    var knocked = body.health() < health && body.lift() > KNOCKED;
    health = body.health();
    if (knocked) {
      stop();
      return;
    }
    for (var command : commands) {
      if (command instanceof BodyCommand.Break(var cell)) {
        dig(body, cell);
        return;
      }
      if (command instanceof BodyCommand.Place(var cell)) {
        stop();
        place(body, cell, tick);
        return;
      }
    }
    stop();
  }

  private void dig(Body body, BlockPos cell) {
    var block = site.at(cell);
    if (dig.filter(now -> now.cell().equals(cell) && now.block().equals(block)).isEmpty()) stop();
    if (!reaches(body, cell) || !site.breakable(cell)) {
      stop();
      return;
    }
    var before = dig.orElseGet(() -> new Dig<>(cell, block, 0, 0));
    var now = before.further(site.wield(cell));
    dig = Optional.of(now);
    site.strike(cell, before.ticks() % SOUND_EVERY == 0);
    if (!BreakTime.whole(now.done())) {
      if (before.ticks() == 0 || now.stage() != before.stage()) site.crack(cell, now.done());
      return;
    }
    if (site.take(cell)) blocks.updateAndGet(left -> Math.min(MOST, left + 1));
    stop();
  }

  private void place(Body body, BlockPos cell, long tick) {
    if (blocks.get() == 0 || tick < idleUntil || !reaches(body, cell) || !site.fits(cell)) return;
    if (!site.put(cell)) return;
    blocks.decrementAndGet();
    idleUntil = tick + PLACE_TICKS;
  }

  private static boolean reaches(Body body, BlockPos cell) {
    var box = AABB.ofCell(cell);
    var eye = body.eye();
    var nearest =
        new Vec3(
            Math.clamp(eye.x(), box.min().x(), box.max().x()),
            Math.clamp(eye.y(), box.min().y(), box.max().y()),
            Math.clamp(eye.z(), box.min().z(), box.max().z()));
    return eye.distance(nearest) <= REACH;
  }

  /** Leaves off breaking, whose crack goes, and takes its weapon up again. */
  public void stop() {
    if (dig.isEmpty()) return;
    site.crack(dig.orElseThrow().cell(), 0);
    dig = Optional.empty();
    site.rest();
  }
}
