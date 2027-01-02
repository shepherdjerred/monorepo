package com.shepherdjerred.thestorm.landmarks.domain.run;

import java.util.Set;
import java.util.UUID;

/**
 * Living players at a site right now.
 *
 * @param starting those close enough to the start to set the event off
 * @param inside everyone within the site, including those who are starting it
 */
public record Presence(Set<UUID> starting, Set<UUID> inside) {
  public static final Presence NOBODY = new Presence(Set.of(), Set.of());

  public Presence {
    starting = Set.copyOf(starting);
    inside = Set.copyOf(inside);
    if (!inside.containsAll(starting)) {
      throw new IllegalArgumentException("whoever starts an event is inside the site");
    }
  }
}
