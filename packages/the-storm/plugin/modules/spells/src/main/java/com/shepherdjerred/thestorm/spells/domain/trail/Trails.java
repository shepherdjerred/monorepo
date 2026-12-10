package com.shepherdjerred.thestorm.spells.domain.trail;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Where each player has recently been: a fixed-size ring of position samples per player, newest
 * last, so Echo can return a player to where they stood a few seconds ago. A trail only ever holds
 * one world's samples; a sample in another world starts it afresh. Main thread only; time is passed
 * in.
 */
public final class Trails {

  private final int capacity;
  private final Map<UUID, ArrayDeque<Sample>> byPlayer = new HashMap<>();

  /**
   * One sample.
   *
   * @param at when it was taken
   * @param world the world key
   * @param position the player's feet
   * @param yaw where they faced
   * @param pitch where they looked
   */
  public record Sample(Instant at, String world, Vec3 position, float yaw, float pitch) {}

  /** Trails of at most {@code capacity} samples each. */
  public Trails(int capacity) {
    if (capacity < 1) {
      throw new IllegalArgumentException("a trail needs room for a sample: " + capacity);
    }
    this.capacity = capacity;
  }

  /** Adds {@code sample} to {@code player}'s trail, dropping the oldest when full. */
  public void record(UUID player, Sample sample) {
    var trail = byPlayer.computeIfAbsent(player, ignored -> new ArrayDeque<>());
    var newest = trail.peekLast();
    if (newest != null && !newest.world().equals(sample.world())) {
      trail.clear();
    } else if (newest != null && sample.at().isBefore(newest.at())) {
      return;
    }
    if (trail.size() == capacity) {
      trail.removeFirst();
    }
    trail.addLast(sample);
  }

  /** The newest sample of {@code player}'s trail taken at or before {@code when}. */
  public Optional<Sample> at(UUID player, Instant when) {
    var trail = byPlayer.get(player);
    if (trail == null) {
      return Optional.empty();
    }
    var newestFirst = trail.descendingIterator();
    while (newestFirst.hasNext()) {
      var sample = newestFirst.next();
      if (!sample.at().isAfter(when)) {
        return Optional.of(sample);
      }
    }
    return Optional.empty();
  }

  /** Forgets {@code player}'s trail (they left or changed world). */
  public void clear(UUID player) {
    byPlayer.remove(player);
  }

  /** How many samples {@code player}'s trail holds. */
  public int size(UUID player) {
    var trail = byPlayer.get(player);
    return trail == null ? 0 : trail.size();
  }
}
