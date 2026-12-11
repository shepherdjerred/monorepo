package com.shepherdjerred.thestorm.spells.domain.temporary;

import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Lights that follow a player (Glimmer). Each wisp remembers its owner's newest short-lived
 * temporary light; the ticker asks {@link #due} whether to light a new block where the owner now
 * is. A light is only relit after the owner moves {@code step} blocks or the old light is about to
 * go out, so a running player costs a few storage writes a second, not one per block walked. Main
 * thread only; time is passed in.
 */
public final class Wisps {

  private final Map<UUID, Wisp> byOwner = new LinkedHashMap<>();

  /**
   * One following light.
   *
   * @param until when it stops following
   * @param step how far the owner moves before it relights
   * @param linger how long each light stays lit
   * @param last the newest light it placed, if any
   */
  private record Wisp(Instant until, int step, Duration linger, Optional<Lit> last) {}

  /**
   * A light placed for a wisp.
   *
   * @param spot where it is
   * @param goesOut when it reverts
   */
  private record Lit(Spot spot, Instant goesOut) {}

  /**
   * A block a light may stand in.
   *
   * @param world the world key
   * @param pos the block
   */
  public record Spot(String world, BlockPos pos) {}

  /**
   * Starts (or renews) {@code owner}'s wisp until {@code until}, relighting every {@code step}
   * blocks with lights that last {@code linger}.
   */
  public void start(UUID owner, Instant until, int step, Duration linger) {
    if (step < 1 || !linger.isPositive()) {
      throw new IllegalArgumentException("a wisp needs a positive step and linger");
    }
    var last = Optional.ofNullable(byOwner.get(owner)).flatMap(Wisp::last);
    byOwner.put(owner, new Wisp(until, step, linger, last));
  }

  /** Stops {@code owner}'s wisp; lights already placed revert on their own. */
  public void stop(UUID owner) {
    byOwner.remove(owner);
  }

  /** The owners whose wisps still follow them at {@code now}; ended wisps are dropped. */
  public List<UUID> active(Instant now) {
    byOwner.values().removeIf(wisp -> !wisp.until().isAfter(now));
    return new ArrayList<>(byOwner.keySet());
  }

  /** How long each of {@code owner}'s lights lasts, while their wisp follows them. */
  public Optional<Duration> linger(UUID owner) {
    return Optional.ofNullable(byOwner.get(owner)).map(Wisp::linger);
  }

  /**
   * True when {@code owner}'s wisp should light {@code spot}: it has no light yet, the owner
   * changed world or moved at least its step from the last light, or that light goes out within
   * {@code margin} (one sweep, so the light never blinks out under a still owner).
   */
  public boolean due(UUID owner, Spot spot, Instant now, Duration margin) {
    var wisp = byOwner.get(owner);
    if (wisp == null || !wisp.until().isAfter(now)) {
      return false;
    }
    return wisp.last()
        .map(lit ->
            !lit.spot().world().equals(spot.world())
                || lit.spot().pos().distanceSquared(spot.pos()) >= wisp.step() * wisp.step()
                || !lit.goesOut().isAfter(now.plus(margin)))
        .orElse(true);
  }

  /** Records that {@code owner}'s wisp lit {@code spot} at {@code now}. */
  public void lit(UUID owner, Spot spot, Instant now) {
    var wisp = byOwner.get(owner);
    if (wisp != null) {
      var lit = new Lit(spot, now.plus(wisp.linger()));
      byOwner.put(owner, new Wisp(wisp.until(), wisp.step(), wisp.linger(), Optional.of(lit)));
    }
  }
}
