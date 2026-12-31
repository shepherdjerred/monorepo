package com.shepherdjerred.thestorm.core.counters;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import java.time.Instant;
import java.time.InstantSource;
import java.time.temporal.ChronoUnit;
import java.util.Collection;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.bukkit.World;
import org.bukkit.entity.Player;

/**
 * Counts how often things happen, by thing and world, without recording who did them or where.
 * Published by the plugin as a core service. {@link #add} only touches memory, so listeners can
 * call it on the main thread; the stats module saves the counts every few seconds.
 *
 * <p>A module calls {@link #declare} once with the subkeys it can count: tower ids, biome keys,
 * quest giver ids. Subkeys come from code or server content, never from players. A subkey that was
 * not declared is counted as {@link #OTHER}, so a bug cannot store arbitrary text or create
 * unlimited rows.
 */
public final class GameCounters {

  /** Holds counts whose subkey was not declared or is past the counter's limit. */
  public static final String OTHER = "other";

  public static final int MAX_SUBKEY_LENGTH = 64;

  /**
   * Lowercase words joined by {@code . : / > -}. Every word starts with a letter and no UUID fits,
   * so coordinates and player ids are refused. Matches {@code gameCounterSubkeyPattern} in the
   * storm-stats ingest contract.
   */
  public static final Pattern SUBKEY =
      Pattern.compile(
          "^(?!.*[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})"
              + "[a-z][a-z0-9_]*(?:[.:/>-][a-z][a-z0-9_]*)*$");

  /** One running count. {@code world} is the Bukkit world name; {@code hour} is the UTC hour. */
  public record Cell(GameCounter counter, String subkey, String world, Instant hour) {}

  /**
   * Counts taken for saving. {@code started} holds counters declared since the last one, with the
   * time they began counting.
   */
  public record Batch(Map<GameCounter, Instant> started, Map<Cell, Long> counts) {
    public Batch {
      started = Map.copyOf(started);
      counts = Map.copyOf(counts);
    }

    public boolean isEmpty() {
      return started.isEmpty() && counts.isEmpty();
    }
  }

  private final InstantSource time;
  private final Map<GameCounter, Set<String>> declared = new ConcurrentHashMap<>();
  private final Map<GameCounter, Instant> started = new ConcurrentHashMap<>();
  private final Map<Cell, Long> pending = new ConcurrentHashMap<>();

  public GameCounters(InstantSource time) {
    this.time = time;
  }

  /** Whether what {@code player} does is counted: not an NPC, and not staff in vanish. */
  public static boolean countable(Player player) {
    return Humans.isHuman(player) && !PlayerVisibility.hidden(player);
  }

  /**
   * Starts {@code counter} and allows {@code subkeys}. Call it again to allow more, for example
   * when a Stargate is built. Subkeys past the counter's limit are counted as {@link #OTHER}.
   */
  public void declare(GameCounter counter, Collection<String> subkeys) {
    for (var subkey : subkeys) {
      if (subkey.length() > MAX_SUBKEY_LENGTH
          || OTHER.equals(subkey)
          || !SUBKEY.matcher(subkey).matches()) {
        throw new IllegalArgumentException(
            "invalid subkey for counter " + counter.key() + ": " + subkey);
      }
    }
    var allowed =
        declared.computeIfAbsent(
            counter,
            ignored -> {
              started.put(counter, time.instant());
              return ConcurrentHashMap.newKeySet();
            });
    for (var subkey : subkeys) {
      if (allowed.size() < counter.maxSubkeys()) {
        allowed.add(subkey);
      }
    }
  }

  /** Counts one {@code subkey} in {@code world}. The counter must have been declared. */
  public void add(GameCounter counter, String subkey, World world) {
    add(counter, subkey, world, 1);
  }

  /** {@link #add(GameCounter, String, World)} for a measured amount, which must be positive. */
  public void add(GameCounter counter, String subkey, World world, long amount) {
    if (amount <= 0) {
      throw new IllegalArgumentException("amount must be positive: " + amount);
    }
    var allowed = declared.get(counter);
    if (allowed == null) {
      throw new IllegalStateException("counter " + counter.key() + " was never declared");
    }
    var kept = allowed.contains(subkey) ? subkey : OTHER;
    var hour = time.instant().truncatedTo(ChronoUnit.HOURS);
    pending.merge(new Cell(counter, kept, world.getName(), hour), amount, Long::sum);
  }

  /** Removes and returns everything counted since the last call. */
  public Batch drain() {
    return new Batch(take(started), take(pending));
  }

  /** Puts back a batch that could not be saved, to be saved with the next one. */
  public void restore(Batch batch) {
    batch.started().forEach(started::putIfAbsent);
    batch.counts().forEach((cell, count) -> pending.merge(cell, count, Long::sum));
  }

  private static <K, V> Map<K, V> take(Map<K, V> source) {
    var taken = new HashMap<K, V>();
    for (var key : Set.copyOf(source.keySet())) {
      var value = source.remove(key);
      if (value != null) {
        taken.put(key, value);
      }
    }
    return taken;
  }
}
