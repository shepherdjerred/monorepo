package com.shepherdjerred.thestorm.skyplay.domain.race;

import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;

/** Every player's fastest race on every course. */
public final class BestTimes {

  /** Of two equal times, the one flown first stays ahead. */
  private static final Comparator<BestTime> FASTEST =
      Comparator.comparing(BestTime::time).thenComparing(BestTime::at);

  private record Key(UUID player, String course) {}

  private final Map<Key, BestTime> times = new HashMap<>();

  /** Keeps {@code time} if it is the player's fastest on its course. */
  public boolean offer(BestTime time) {
    var key = new Key(time.player(), time.course());
    var before = times.get(key);
    if (before != null && FASTEST.compare(before, time) <= 0) {
      return false;
    }
    times.put(key, time);
    return true;
  }

  public Optional<BestTime> of(UUID player, String course) {
    return Optional.ofNullable(times.get(new Key(player, course)));
  }

  /** The fastest {@code most} on {@code course}, fastest first. */
  public List<BestTime> fastest(String course, int most) {
    return on(course).sorted(FASTEST).limit(most).toList();
  }

  /** Where {@code time} stands on its course; the fastest is first. */
  public long rank(BestTime time) {
    return 1 + on(time.course()).filter(other -> FASTEST.compare(other, time) < 0).count();
  }

  public void forget(UUID player) {
    times.keySet().removeIf(key -> key.player().equals(player));
  }

  private Stream<BestTime> on(String course) {
    return times.values().stream().filter(time -> time.course().equals(course));
  }
}
