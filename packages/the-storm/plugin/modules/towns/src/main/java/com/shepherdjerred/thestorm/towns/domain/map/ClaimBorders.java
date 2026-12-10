package com.shepherdjerred.thestorm.towns.domain.map;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.SortedSet;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.Function;

/**
 * The borders of claimed land around a player, for drawing in the world. A chunk edge is a border
 * wherever the holders on its two sides differ; the held side gets a segment, so two holdings that
 * touch each draw their own. Straight runs of one holder's border along one line are merged.
 */
public final class ClaimBorders {

  private static final int CHUNK = 16;

  private ClaimBorders() {}

  /**
   * Who holds a chunk, as one viewer tells land apart.
   *
   * @param townId the camp or town holding the chunk
   * @param resident the viewer, when the chunk is kept for them alone; empty for land the holding
   *     shares, including chunks kept for other members
   */
  public record Holder(UUID townId, Optional<UUID> resident) {

    /** {@code claim}'s holder as {@code viewer} sees it. */
    public static Holder seenBy(Claim claim, UUID viewer) {
      return new Holder(claim.townId(), claim.resident().filter(viewer::equals));
    }
  }

  /**
   * The side of the held land a border runs along. {@link #dx()} and {@link #dz()} point out of the
   * land, towards the chunk beyond the border.
   */
  public enum Side {
    NORTH(0, -1),
    SOUTH(0, 1),
    WEST(-1, 0),
    EAST(1, 0);

    private final int dx;
    private final int dz;

    Side(int dx, int dz) {
      this.dx = dx;
      this.dz = dz;
    }

    public int dx() {
      return dx;
    }

    public int dz() {
      return dz;
    }

    /** True when the border runs along the x axis, at a fixed z. */
    public boolean alongX() {
      return dz != 0;
    }

    /** The block coordinate of this side of chunk ({@code x}, {@code z}). */
    int line(int x, int z) {
      var cell = alongX() ? z : x;
      return (cell + Math.max(0, dx + dz)) * CHUNK;
    }

    /** Where this side of chunk ({@code x}, {@code z}) starts along its line. */
    int start(int x, int z) {
      return (alongX() ? x : z) * CHUNK;
    }
  }

  /**
   * A straight run of border in block coordinates.
   *
   * @param holder who holds the land on the inner side
   * @param side which side of that land the border runs along
   * @param line the border's z for {@link Side#alongX() x-axis} sides, else its x
   * @param from the first block along the line, inclusive
   * @param to the last block along the line, exclusive
   */
  public record Segment(Holder holder, Side side, int line, int from, int to) {

    public Segment {
      if (to <= from) {
        throw new IllegalArgumentException("a segment runs forwards: " + from + ".." + to);
      }
    }
  }

  private record Line(Holder holder, Side side, int line) {}

  /**
   * The borders of every held chunk at most {@code radius} chunks from {@code centre} on both axes.
   * Neighbours just outside that square are looked up too, so a border is only drawn where the land
   * really ends.
   *
   * @param holderAt who holds a chunk, or empty for wilderness
   */
  public static List<Segment> around(
      ChunkPos centre, int radius, Function<ChunkPos, Optional<Holder>> holderAt) {
    var seen = new HashMap<ChunkPos, Optional<Holder>>();
    Function<ChunkPos, Optional<Holder>> lookup = chunk -> seen.computeIfAbsent(chunk, holderAt);
    var starts = new LinkedHashMap<Line, SortedSet<Integer>>();
    for (var chunk : centre.square(radius)) {
      lookup
          .apply(chunk)
          .ifPresent(holder -> {
            for (var side : Side.values()) {
              var beyond =
                  new ChunkPos(chunk.world(), chunk.x() + side.dx(), chunk.z() + side.dz());
              if (!lookup.apply(beyond).equals(Optional.of(holder))) {
                starts
                    .computeIfAbsent(
                        new Line(holder, side, side.line(chunk.x(), chunk.z())),
                        line -> new TreeSet<>())
                    .add(side.start(chunk.x(), chunk.z()));
              }
            }
          });
    }
    return merge(starts);
  }

  private static List<Segment> merge(Map<Line, SortedSet<Integer>> starts) {
    var segments = new ArrayList<Segment>();
    starts.forEach((line, edges) -> {
      int from = edges.first();
      int to = from;
      for (int start : edges) {
        if (start > to) {
          segments.add(new Segment(line.holder(), line.side(), line.line(), from, to));
          from = start;
        }
        to = start + CHUNK;
      }
      segments.add(new Segment(line.holder(), line.side(), line.line(), from, to));
    });
    return List.copyOf(segments);
  }
}
