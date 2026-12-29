package com.shepherdjerred.thestorm.towns.domain.protection;

import java.util.Optional;
import java.util.Set;

/**
 * Land alone. Locks, historical custody, protected areas and placement provenance remain separate.
 */
public record LandVerdict(TrustLevel level, Set<Source> sources, Optional<Gate> gate) {
  public enum Source {
    MEMBER,
    RESIDENT,
    FRIEND,
    TRUST,
    GUEST,
    BUILDER,
    ALLIANCE,
    NATION,
    PUBLIC
  }

  public enum Gate {
    PERSONAL,
    OUTSIDE_BUILDERS,
    NO_GRANT,
    OWN_PLACEMENTS_ONLY,
    REVOKED
  }

  public LandVerdict {
    sources = Set.copyOf(sources);
  }

  public static LandVerdict allow(TrustLevel level, Set<Source> sources) {
    return new LandVerdict(level, sources, Optional.empty());
  }

  public static LandVerdict deny(Gate gate) {
    return new LandVerdict(TrustLevel.OUTSIDER, Set.of(), Optional.of(gate));
  }
}
