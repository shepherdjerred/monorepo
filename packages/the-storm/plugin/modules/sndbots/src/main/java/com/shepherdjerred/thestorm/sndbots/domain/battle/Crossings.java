package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.live.Claim;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Predicate;

/**
 * Who is digging or building a way through where, so that one does it for all who are cut off
 * together. A claim ends when its digger is through, dies or takes far too long. Any thread may
 * ask.
 */
final class Crossings {

  private record Held(Claim claim, long until) {}

  private final Predicate<CombatantId> alive;
  private final Map<CombatantId, Held> held = new HashMap<>();

  /**
   * @param alive whether a bot is alive
   */
  Crossings(Predicate<CombatantId> alive) {
    this.alive = alive;
  }

  /** Whether somebody else is at a way that would serve {@code claim}. */
  synchronized boolean taken(Claim claim, long tick) {
    held.keySet().removeIf(digger -> !alive.test(digger));
    return held.values().stream()
        .filter(now -> now.until() > tick)
        .map(Held::claim)
        .anyMatch(
            other -> !other.digger().id().equals(claim.digger().id()) && other.sameWayAs(claim));
  }

  /**
   * Takes {@code claim} until {@code until}, unless somebody else has; says whether it did. Who
   * starts again on the same way gets no longer for it, and once that is up holds nobody.
   */
  synchronized boolean claim(Claim claim, long tick, long until) {
    if (taken(claim, tick)) return false;
    held.merge(
        claim.digger().id(),
        new Held(claim, until),
        (before, now) -> before.claim().sameWayAs(claim) ? new Held(claim, before.until()) : now);
    return true;
  }

  /** {@code digger} no longer has anything to dig or build. */
  synchronized void leave(CombatantId digger) {
    held.remove(digger);
  }
}
