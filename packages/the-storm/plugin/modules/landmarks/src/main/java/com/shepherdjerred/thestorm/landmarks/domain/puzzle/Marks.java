package com.shepherdjerred.thestorm.landmarks.domain.puzzle;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.OptionalInt;
import org.jspecify.annotations.Nullable;

/** Marks on a floor that count once somebody has stood on them for a moment. */
public final class Marks {
  /** Somebody this near a mark stands on it. */
  public static final double SIZE = 1.3;

  /** Feet this far above or below it are on another floor, or jumping over it. */
  private static final double HEIGHT = 1.5;

  private final List<Spot> spots;
  private final Duration stand;
  private final @Nullable Instant[] since;
  private final boolean[] counted;

  public Marks(List<Spot> spots, Duration stand) {
    this.spots = List.copyOf(spots);
    this.stand = stand;
    since = new @Nullable Instant[spots.size()];
    counted = new boolean[spots.size()];
  }

  public List<Spot> spots() {
    return spots;
  }

  /** Whether somebody stands on a mark that has not counted yet. */
  public boolean waiting(int mark) {
    return since[mark] != null && !counted[mark];
  }

  /**
   * The mark that counts now, if one does. It counts again after everybody has stepped off it.
   *
   * @param people where everybody in the room is
   */
  public OptionalInt look(List<Spot> people, Instant now) {
    var found = OptionalInt.empty();
    for (var k = 0; k < spots.size(); k++) {
      var spot = spots.get(k);
      if (people.stream().noneMatch(who -> on(spot, who))) {
        since[k] = null;
        counted[k] = false;
        continue;
      }
      var from = since[k];
      if (from == null) {
        from = now;
        since[k] = now;
      }
      if (counted[k] || found.isPresent() || now.isBefore(from.plus(stand))) continue;
      counted[k] = true;
      found = OptionalInt.of(k);
    }
    return found;
  }

  /** Whether somebody stands on a mark. */
  public static boolean on(Spot mark, Spot who) {
    return mark.flat(who) <= SIZE && Math.abs(mark.y() - who.y()) <= HEIGHT;
  }
}
