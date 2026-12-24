package com.shepherdjerred.thestorm.world.domain;

import java.time.Duration;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * How long a player has recently spent in each world. Older time fades as they play, not while they
 * are away: after {@link #HALF_LIFE} more of play, an hour counts as half an hour.
 *
 * @param seconds faded seconds by world name
 */
public record RecentWorlds(Map<String, Double> seconds) {

  /** Play after which earlier time counts half: a few evenings in a new world outweigh the old. */
  public static final Duration HALF_LIFE = Duration.ofHours(10);

  public RecentWorlds {
    seconds = Map.copyOf(seconds);
  }

  /** This history after {@code time} more in {@code world}. */
  public RecentWorlds spent(String world, Duration time) {
    var kept = Math.pow(0.5, (double) time.toSeconds() / HALF_LIFE.toSeconds());
    var next = new HashMap<String, Double>();
    seconds.forEach((name, value) -> next.put(name, value * kept));
    next.merge(world, (double) time.toSeconds(), Double::sum);
    return new RecentWorlds(next);
  }

  /** The world with the most recent time; equal times go to the first name. */
  public Optional<String> most() {
    return seconds.entrySet().stream()
        .max(
            Map.Entry.<String, Double>comparingByValue()
                .thenComparing(Map.Entry.comparingByKey(Comparator.reverseOrder())))
        .map(Map.Entry::getKey);
  }
}
