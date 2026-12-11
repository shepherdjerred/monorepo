package com.shepherdjerred.thestorm.messages.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * How often one kind of game announcement may go out: each {@code (game, kind)} pair at most once
 * per {@code gap}. An announcement exactly {@code gap} after the last one of its pair is allowed.
 * Pairs are independent, so a lobby opening never holds back the same game's result.
 *
 * @param gap the shortest time between two announcements of one pair; positive
 * @param last when each pair was last announced
 */
public record AnnouncementCadence(Duration gap, Map<Moment, Instant> last) {

  public AnnouncementCadence {
    if (gap.isNegative() || gap.isZero()) {
      throw new IllegalArgumentException("gap must be positive: " + gap);
    }
    last = Map.copyOf(last);
  }

  /** A cadence that has announced nothing yet. */
  public static AnnouncementCadence of(Duration gap) {
    return new AnnouncementCadence(gap, Map.of());
  }

  /**
   * The cadence after announcing {@code moment} at {@code now}, or empty when the pair was
   * announced less than {@code gap} ago and must stay quiet.
   */
  public Optional<AnnouncementCadence> admit(Moment moment, Instant now) {
    var previous = last.get(moment);
    if (previous != null && now.isBefore(previous.plus(gap))) {
      return Optional.empty();
    }
    var next = new HashMap<>(last);
    next.put(moment, now);
    return Optional.of(new AnnouncementCadence(gap, next));
  }

  /**
   * One kind of announcement for one game.
   *
   * @param game the game, such as {@code rwf} or {@code arena:colosseum}
   * @param kind what happened, such as a lobby opening
   */
  public record Moment(String game, String kind) {

    public Moment {
      if (game.isBlank() || kind.isBlank()) {
        throw new IllegalArgumentException("game and kind must not be blank");
      }
    }
  }
}
