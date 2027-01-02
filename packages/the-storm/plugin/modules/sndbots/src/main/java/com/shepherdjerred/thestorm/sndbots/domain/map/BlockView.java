package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.List;
import java.util.stream.IntStream;

/**
 * A {@link BlockGrid} as it was when it was published. Nothing ever changes it, so any thread may
 * read one for as long as it likes, and two cells read from it were there at the same time.
 *
 * <p>Whoever works something out from a view should keep its {@link #revision}: a later view says
 * what has changed since, a {@link Cube} at a time. Keeping the view itself allows a finer check,
 * comparing just the cells that matter in the two.
 */
public final class BlockView extends Blocks {

  private final long[] changed;
  private final long revision;

  /** {@code cubes} and {@code changed} must never change again. */
  BlockView(Blocks blocks, byte[][] cubes, long[] changed, long revision) {
    super(blocks.bounds(), blocks.layout, cubes);
    this.changed = changed;
    this.revision = revision;
  }

  /** How many changes had been made. */
  public long revision() {
    return revision;
  }

  /** The revision at which each cube last changed. */
  long[] changes() {
    return changed.clone();
  }

  /** Every cube changed after {@code revision}. */
  public List<Cube> changedSince(long revision) {
    if (revision >= this.revision) return List.of();
    return IntStream.range(0, changed.length)
        .filter(cube -> changed[cube] > revision)
        .mapToObj(layout::at)
        .toList();
  }

  /** Whether any cube touching the box from {@code low} to {@code high} changed after then. */
  public boolean changedSince(long revision, BlockPos low, BlockPos high) {
    return revision < this.revision && layout.any(low, high, cube -> changed[cube] > revision);
  }
}
