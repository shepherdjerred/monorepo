package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.EnumSet;
import java.util.Set;

/** The RCON receipt shared with the Temporal reconciliation activity. */
public record FountainProtocol(int version, String prefix, Set<State> states) {

  public FountainProtocol {
    states = Set.copyOf(states);
    if (version != 1
        || !prefix.equals("SEASONAL_FOUNTAIN")
        || !states.equals(EnumSet.allOf(State.class))) {
      throw new IllegalArgumentException("unsupported seasonal fountain reconciliation protocol");
    }
  }

  public String receipt(State state) {
    return prefix + " " + state.name();
  }

  public enum State {
    UNCHANGED,
    PLACED,
    RESTORED,
    DEFERRED,
    DRIFT,
    PAUSED
  }
}
