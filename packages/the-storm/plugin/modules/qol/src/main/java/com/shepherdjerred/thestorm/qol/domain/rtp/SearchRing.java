package com.shepherdjerred.thestorm.qol.domain.rtp;

import java.util.List;
import java.util.Optional;

/**
 * An annulus of block distances from spawn, short of the world border.
 *
 * @param inner the nearest a landing may be
 * @param outer the farthest a landing may be
 */
public record SearchRing(int inner, int outer) {

  public SearchRing {
    if (inner < 0 || outer <= inner) {
      throw new IllegalArgumentException("ring " + inner + ".." + outer);
    }
  }

  /**
   * The ring starting {@code gap} blocks past {@code farthest} and extending {@code band} further,
   * clamped to {@code maxRadius}. Empty when the border leaves no room.
   */
  public static Optional<SearchRing> around(int farthest, int gap, int band, int maxRadius) {
    if (farthest < 0 || gap < 0 || band <= 0 || maxRadius < 0) {
      throw new IllegalArgumentException("negative search bound");
    }
    var inner = farthest + gap;
    var outer = Math.min(inner + band, maxRadius);
    if (outer <= inner) {
      return Optional.empty();
    }
    return Optional.of(new SearchRing(inner, outer));
  }

  /**
   * The ring from {@code inner} out to {@code maxRadius}, for a world searched across its whole
   * border. Empty when the border leaves no room.
   */
  public static Optional<SearchRing> within(int inner, int maxRadius) {
    if (inner < 0 || maxRadius < 0) {
      throw new IllegalArgumentException("negative search bound");
    }
    if (maxRadius <= inner) {
      return Optional.empty();
    }
    return Optional.of(new SearchRing(inner, maxRadius));
  }

  /** Selected search ring and whether it fell back from a border-saturated outer ring. */
  public record Choice(SearchRing ring, boolean fallback) {}

  private static final int FALLBACK_INNER_CAP = 256;

  /**
   * Prefers {@link #around(int, int, int, int)}, falling back to {@link #within(int, int)} when
   * claims have reached close enough to the world border that no outer ring remains.
   */
  public static Optional<Choice> aroundOrWithin(int farthest, int gap, int band, int maxRadius) {
    var preferred = around(farthest, gap, band, maxRadius);
    if (preferred.isPresent()) {
      return Optional.of(new Choice(preferred.orElseThrow(), false));
    }
    return within(Math.min(gap, FALLBACK_INNER_CAP), maxRadius).map(ring -> new Choice(ring, true));
  }

  /** Distance from spawn to the farthest of {@code points}, or 0 when there are none. */
  public static int farthest(BlockPoint spawn, List<BlockPoint> points) {
    var max = 0;
    for (var point : points) {
      max = Math.max(max, spawn.distanceTo(point));
    }
    return max;
  }
}
