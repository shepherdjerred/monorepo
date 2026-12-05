package com.shepherdjerred.thestorm.rwfbots.app;

import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondRecord;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondTracker;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Thread-safe in-memory cache of player-personality bonds: loaded once from {@link BondStore} at
 * enable, read during match drafting and combat, and updated after each match settlement or player
 * reset. Uses copy-on-write immutable snapshots so reads are lock-free and never observe torn
 * updates.
 */
public final class BondCache {

  private static final Comparator<BondRecord> BY_RANKING =
      Comparator.comparingInt(BondRecord::points)
          .reversed()
          .thenComparing(BondRecord::personalityId);

  private volatile Map<BondTracker.PairKey, BondRecord> records = Map.of();
  private volatile boolean loaded;

  /** Replaces the entire cache with what the store holds. */
  public synchronized void load(Collection<BondRecord> stored) {
    var next = new HashMap<BondTracker.PairKey, BondRecord>(stored.size());
    for (var record : stored) {
      next.put(new BondTracker.PairKey(record.playerUuid(), record.personalityId()), record);
    }
    records = Map.copyOf(next);
    loaded = true;
  }

  /** Whether the store has been read; until then no prior bonds are visible. */
  public boolean loaded() {
    return loaded;
  }

  /** Upserts {@code updated} records into the cache. */
  public synchronized void put(Collection<BondRecord> updated) {
    if (updated.isEmpty()) {
      return;
    }
    var next = new HashMap<>(records);
    for (var record : updated) {
      next.put(new BondTracker.PairKey(record.playerUuid(), record.personalityId()), record);
    }
    records = Map.copyOf(next);
  }

  /** Removes every cached bond belonging to {@code player}. */
  public synchronized void evictPlayer(UUID player) {
    var current = records;
    var next = new HashMap<BondTracker.PairKey, BondRecord>(current.size());
    for (var entry : current.entrySet()) {
      if (!entry.getKey().human().equals(player)) {
        next.put(entry.getKey(), entry.getValue());
      }
    }
    records = Map.copyOf(next);
  }

  /** Looks up the cached bond for {@code (player, personalityId)}, if any. */
  public Optional<BondRecord> bond(UUID player, String personalityId) {
    return Optional.ofNullable(records.get(new BondTracker.PairKey(player, personalityId)));
  }

  /** Returns all cached bonds of {@code player}, ordered by points descending then personality. */
  public List<BondRecord> bondsOf(UUID player) {
    var result = new ArrayList<BondRecord>();
    for (var entry : records.entrySet()) {
      if (entry.getKey().human().equals(player)) {
        result.add(entry.getValue());
      }
    }
    result.sort(BY_RANKING);
    return List.copyOf(result);
  }

  /**
   * Computes returning-bot draft weights summed across {@code humans} for every personality with a
   * positive bond draft weight.
   */
  public Map<String, Double> returningWeights(Collection<UUID> humans) {
    if (humans.isEmpty()) {
      return Map.of();
    }
    var humanSet = Set.copyOf(humans);
    var weights = new HashMap<String, Double>();
    for (var entry : records.entrySet()) {
      if (!humanSet.contains(entry.getKey().human())) {
        continue;
      }
      var weight = entry.getValue().draftWeight();
      if (weight > 0.0) {
        weights.merge(entry.getKey().personalityId(), weight, Double::sum);
      }
    }
    return Map.copyOf(weights);
  }

  /**
   * Returns a snapshot of cached bonds for {@code humans}, keyed by {@link BondTracker.PairKey}.
   */
  public Map<BondTracker.PairKey, BondRecord> snapshotFor(Collection<UUID> humans) {
    if (humans.isEmpty()) {
      return Map.of();
    }
    var humanSet = Set.copyOf(humans);
    var subset = new HashMap<BondTracker.PairKey, BondRecord>();
    for (var entry : records.entrySet()) {
      if (humanSet.contains(entry.getKey().human())) {
        subset.put(entry.getKey(), entry.getValue());
      }
    }
    return Map.copyOf(subset);
  }

  /** Number of cached player-personality bond records. */
  public int size() {
    return records.size();
  }
}
