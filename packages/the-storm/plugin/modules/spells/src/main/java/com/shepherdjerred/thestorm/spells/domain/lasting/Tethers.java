package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;

/**
 * Creatures chained to a spot for a while (Tether). Each creature carries at most one tether; each
 * tick the adapter asks {@link #yank} what to do with a tethered creature standing somewhere. Every
 * way a tether ends returns the tethers it removed, so the adapter cleans up each exactly once.
 * Main thread only; time is passed in.
 */
public final class Tethers {

  /** A creature more than this many leashes away has left by other means; the chain snaps. */
  static final double SNAP_FACTOR = 4;

  /** How much of the excess distance one yank closes, before the strength cap. */
  private static final double YANK_SHARE = 0.5;

  /** The least a yank pulls, so a creature just past the leash still comes back. */
  private static final double MIN_YANK = 0.1;

  /**
   * One tether.
   *
   * @param holder the chained creature
   * @param caster who chained it; the yank acts as them
   * @param spell the spell's id, for its effects
   * @param world the anchor's world key
   * @param anchor where it is chained
   * @param leash how far it may stray, in blocks
   * @param strength the hardest a yank pulls, in blocks per tick
   * @param until when the chain breaks
   */
  public record Tether(
      UUID holder,
      UUID caster,
      String spell,
      String world,
      Vec3 anchor,
      double leash,
      double strength,
      Instant until) {
    public Tether {
      if (!(leash > 0) || !(strength > 0)) {
        throw new IllegalArgumentException("a tether needs a leash and a pull: " + leash);
      }
    }

    /** How far away the creature may get before the chain snaps (a pearl, a teleport). */
    public double snapsAt() {
      return leash * SNAP_FACTOR;
    }
  }

  /** What a tethered creature's position means for its chain. */
  public sealed interface Yank {

    /** Within the leash: nothing to do. */
    record Slack() implements Yank {}

    /** Past the leash: pull it back with {@code velocity}. */
    record Pull(Vec3 velocity) implements Yank {}

    /** Gone too far, or to another world: the chain snaps. */
    record Snap() implements Yank {}
  }

  private final Map<UUID, Tether> byHolder = new LinkedHashMap<>();

  /** Chains {@code tether}'s holder, replacing any earlier chain on it. */
  public void bind(Tether tether) {
    byHolder.put(tether.holder(), tether);
  }

  /** The chain on {@code holder} at {@code now}, if any. */
  public Optional<Tether> of(UUID holder, Instant now) {
    return Optional.ofNullable(byHolder.get(holder)).filter(tether -> tether.until().isAfter(now));
  }

  /** True when no creature is chained (so listeners can return early). */
  public boolean isEmpty() {
    return byHolder.isEmpty();
  }

  /** Every tether still tracked. */
  public List<Tether> all() {
    return List.copyOf(byHolder.values());
  }

  /** What to do with {@code tether}'s holder standing at {@code position} in {@code world}. */
  public static Yank yank(Tether tether, String world, Vec3 position) {
    if (!tether.world().equals(world)) {
      return new Yank.Snap();
    }
    var offset = tether.anchor().minus(position);
    var distance = offset.length();
    if (distance > tether.snapsAt()) {
      return new Yank.Snap();
    }
    if (distance <= tether.leash()) {
      return new Yank.Slack();
    }
    var speed = Math.min(tether.strength(), (distance - tether.leash()) * YANK_SHARE + MIN_YANK);
    var pull = offset.normalized().times(speed);
    return new Yank.Pull(new Vec3(pull.x(), Math.max(pull.y(), MIN_YANK), pull.z()));
  }

  /** Ends the chain on {@code holder}, returning it. */
  public Optional<Tether> release(UUID holder) {
    return Optional.ofNullable(byHolder.remove(holder));
  }

  /** Ends every chain {@code caster} cast, returning them. */
  public List<Tether> releaseCaster(UUID caster) {
    return removeIf(tether -> tether.caster().equals(caster));
  }

  /** Ends every chain that has run out by {@code now}, returning them. */
  public List<Tether> expire(Instant now) {
    return removeIf(tether -> !tether.until().isAfter(now));
  }

  /** Ends every chain (shutdown), returning them. */
  public List<Tether> releaseAll() {
    return removeIf(tether -> true);
  }

  private List<Tether> removeIf(Predicate<Tether> ends) {
    var ended = new ArrayList<Tether>();
    var entries = byHolder.values().iterator();
    while (entries.hasNext()) {
      var tether = entries.next();
      if (ends.test(tether)) {
        ended.add(tether);
        entries.remove();
      }
    }
    return ended;
  }
}
