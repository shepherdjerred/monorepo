package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;

/**
 * Who holds which chunk. Defenders start with all of them. A side takes a chunk by outnumbering the
 * other inside it for long enough, and only a chunk beside ground it already holds; attackers may
 * also start from the edge they arrive at.
 */
public final class Conquest {

  /** How many chunks from the battlefield still counts as being there. */
  private static final double OUTSKIRTS = 4;

  private final Set<Tile> tiles;
  private final Set<Tile> entry;
  private final double captureSeconds;
  private final int needed;
  private final Set<Tile> attacked = new TreeSet<>(Conquest::compare);
  private final Map<Tile, Double> progress = new HashMap<>();

  /**
   * @param tiles every chunk that counts
   * @param entry the chunks attackers can take first
   * @param captureSeconds how long a side must outnumber the other to take a chunk
   * @param winShare the share of chunks attackers must exceed to win, 0 to 1
   */
  public Conquest(
      Collection<Tile> tiles, Collection<Tile> entry, double captureSeconds, double winShare) {
    this.tiles = new TreeSet<>(Conquest::compare);
    this.tiles.addAll(tiles);
    this.entry = Set.copyOf(entry);
    if (this.entry.isEmpty() || !this.tiles.containsAll(this.entry)) {
      throw new IllegalArgumentException("attackers need an edge of the battlefield to start from");
    }
    if (captureSeconds <= 0 || winShare <= 0 || winShare >= 1) {
      throw new IllegalArgumentException("invalid capture rules");
    }
    this.captureSeconds = captureSeconds;
    this.needed = (int) Math.floor(this.tiles.size() * winShare) + 1;
  }

  /** A chunk that changed hands. */
  public record Capture(Tile tile, Side by) {}

  private static int compare(Tile one, Tile other) {
    return one.x() != other.x()
        ? Integer.compare(one.x(), other.x())
        : Integer.compare(one.z(), other.z());
  }

  /** Every chunk that counts, in a fixed order. */
  public List<Tile> tiles() {
    return List.copyOf(tiles);
  }

  /** Who holds {@code tile}; nothing for ground outside the battlefield. */
  public Optional<Side> holder(Tile tile) {
    if (!tiles.contains(tile)) return Optional.empty();
    return Optional.of(attacked.contains(tile) ? Side.ATTACKERS : Side.DEFENDERS);
  }

  /**
   * The chunk of the battlefield somebody in {@code tile} belongs to: that one, or the nearest when
   * they are just outside, as both sides' bases may be. Nothing for somebody far away.
   */
  public Optional<Tile> nearest(Tile tile) {
    return tiles.stream()
        .filter(other -> other.away(tile) <= OUTSKIRTS)
        .min(Comparator.comparingDouble(other -> other.away(tile)));
  }

  public boolean holds(Side side, Tile tile) {
    return holder(tile).filter(side::equals).isPresent();
  }

  public int held(Side side) {
    return side == Side.ATTACKERS ? attacked.size() : tiles.size() - attacked.size();
  }

  /** How many chunks win the war for the attackers. */
  public int needed() {
    return needed;
  }

  public boolean conquered() {
    return attacked.size() >= needed;
  }

  /** How far the side not holding {@code tile} is towards taking it, 0 to 1. */
  public double progress(Tile tile) {
    return progress.getOrDefault(tile, 0.0) / captureSeconds;
  }

  /** Whether {@code side} may take {@code tile} now. */
  public boolean open(Side side, Tile tile) {
    if (!tiles.contains(tile) || holds(side, tile)) return false;
    if (side == Side.ATTACKERS && entry.contains(tile)) return true;
    return tile.neighbours().stream().anyMatch(next -> holds(side, next));
  }

  /** The chunks {@code side} may take now, in a fixed order. */
  public List<Tile> front(Side side) {
    return tiles.stream().filter(tile -> open(side, tile)).toList();
  }

  /**
   * Moves the captures on by {@code seconds}: forwards while the side taking a chunk outnumbers its
   * holder there, nowhere while they are even, and back otherwise.
   */
  public List<Capture> advance(Map<Tile, Headcount> standing, double seconds) {
    var captures = new ArrayList<Capture>();
    for (var tile : tiles) {
      var taker = attacked.contains(tile) ? Side.DEFENDERS : Side.ATTACKERS;
      var count = standing.getOrDefault(tile, Headcount.NOBODY);
      if (advance(tile, taker, count, seconds)) captures.add(new Capture(tile, taker));
    }
    for (var capture : captures) {
      progress.remove(capture.tile());
      if (capture.by() == Side.ATTACKERS) attacked.add(capture.tile());
      else attacked.remove(capture.tile());
    }
    return captures;
  }

  /** Moves one chunk on; true once {@code taker} has taken it. */
  private boolean advance(Tile tile, Side taker, Headcount count, double seconds) {
    var lead = count.of(taker) - count.of(taker.other());
    if (lead == 0 && count.of(taker) > 0) return false;
    if (lead > 0 && open(taker, tile)) {
      return progress.merge(tile, seconds, Double::sum) >= captureSeconds;
    }
    progress.computeIfPresent(tile, (ignored, done) -> done > seconds ? done - seconds : null);
    return false;
  }
}
