package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.util.List;
import java.util.Map;

/**
 * Who comes when an answer is wrong, or when somebody enters a guarded hall.
 *
 * @param wakes how many of each, for one player: the first time, the second time, and so on. The
 *     last one repeats.
 */
public record Guards(Map<String, MobSpec> mobs, List<Map<String, Integer>> wakes) {
  /** Spots where the guards of a room appear. */
  public static final String SPOT = "guard";

  public Guards {
    mobs = Map.copyOf(mobs);
    wakes = wakes.stream().map(Map::copyOf).toList();
    Checks.that(!wakes.isEmpty(), "somebody has to guard the rooms");
    for (var wake : wakes) {
      Checks.that(!wake.isEmpty(), "somebody has to come");
      for (var one : wake.entrySet()) {
        Checks.that(mobs.containsKey(one.getKey()), "no mob is called " + one.getKey());
        var count = one.getValue();
        Checks.that(count >= 1 && count <= 8, "count must be 1 to 8: " + count);
      }
    }
  }

  /** Who comes the next time, after they have come so often. */
  public Map<String, Integer> wake(int times) {
    return wakes.get(Math.min(times, wakes.size() - 1));
  }
}
