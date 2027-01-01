package com.shepherdjerred.thestorm.quests.domain.engine;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Bounded provenance of recent player placements, ordered from oldest to newest write. */
public final class PlacedBlocks {

  public record Position(String world, int x, int y, int z) {}

  public record Block(Position position, String material) {}

  /** Expiry is an exclusive epoch-millisecond boundary shared with SQLite. */
  public record Entry(Block block, long expiresAt) {}

  public record Move(Block source, Position destination) {}

  /** Apply deletions before insertions, together in one transaction. */
  public record Change(Set<Position> removed, List<Entry> stored) {
    public Change {
      removed = Set.copyOf(removed);
      stored = List.copyOf(stored);
    }
  }

  public record Break(boolean mined, Change change) {}

  private final int capacity;
  private final LinkedHashMap<Position, Entry> recent = new LinkedHashMap<>();

  /** Restores entries in write order after the store has applied expiry and capacity. */
  public PlacedBlocks(int capacity, List<Entry> saved) {
    if (capacity < 1 || saved.size() > capacity) {
      throw new IllegalArgumentException("placed-block history exceeds its capacity");
    }
    this.capacity = capacity;
    for (var entry : saved) {
      recent.put(entry.block().position(), entry);
    }
  }

  public Change place(List<Block> blocks, long expiresAt) {
    var entries = blocks.stream().map(block -> new Entry(block, expiresAt)).toList();
    return update(blocks.stream().map(Block::position).toList(), entries);
  }

  /** Any successful break clears provenance, including a stale entry for a different material. */
  public Break breakBlock(Block block, long now) {
    var mined = tracked(block, now) == null;
    return new Break(mined, remove(List.of(block.position())));
  }

  public Change remove(List<Position> positions) {
    return update(positions, List.of());
  }

  /** A piston moves all its blocks at once. Read every source before clearing any positions. */
  public Change move(List<Move> moves, List<Position> destroyed, long now) {
    var affected = new ArrayList<>(destroyed);
    var moved = new ArrayList<Entry>();
    for (var move : moves) {
      affected.add(move.source().position());
      affected.add(move.destination());
      var entry = tracked(move.source(), now);
      if (entry != null) {
        moved.add(
            new Entry(new Block(move.destination(), entry.block().material()), entry.expiresAt()));
      }
    }
    return update(affected, moved);
  }

  public Change expire(long now) {
    var expired =
        recent.values().stream()
            .filter(entry -> entry.expiresAt() <= now)
            .map(entry -> entry.block().position())
            .toList();
    return remove(expired);
  }

  private @org.jspecify.annotations.Nullable Entry tracked(Block block, long now) {
    var entry = recent.get(block.position());
    return entry != null && entry.expiresAt() > now && entry.block().equals(block) ? entry : null;
  }

  private Change update(List<Position> positions, List<Entry> additions) {
    var removed = new LinkedHashSet<Position>();
    for (var position : positions) {
      if (recent.remove(position) != null) {
        removed.add(position);
      }
    }
    for (var entry : additions) {
      recent.put(entry.block().position(), entry);
    }
    while (recent.size() > capacity) {
      removed.add(recent.pollFirstEntry().getKey());
    }
    return new Change(
        removed,
        additions.stream().filter(entry -> recent.containsKey(entry.block().position())).toList());
  }
}
