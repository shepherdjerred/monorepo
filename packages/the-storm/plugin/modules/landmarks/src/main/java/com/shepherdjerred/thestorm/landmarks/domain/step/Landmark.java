package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * One kind of landmark, from its own settings file.
 *
 * @param kind as in the ids of its places, such as {@code storm-spire}
 * @param start where a player sets the event off
 */
public record Landmark(String kind, Near start, List<Step> steps) {
  public Landmark {
    steps = List.copyOf(steps);
    Checks.that(!steps.isEmpty(), "a landmark needs a step");
    Checks.that(
        new HashSet<>(steps.stream().map(Step::id).toList()).size() == steps.size(),
        "two steps have the same id");
  }

  /** The spots that every one of these buildings must have. */
  public Set<String> spots() {
    var needed = new HashSet<String>();
    needed.add(start.spot());
    steps.forEach(step -> needed.addAll(step.spots()));
    return Set.copyOf(needed);
  }

  /** Whether {@code place}, such as {@code storm-spire-3}, is one of these. */
  public boolean covers(String place) {
    return place.startsWith(kind + "-") && place.substring(kind.length() + 1).matches("[0-9]+");
  }
}
