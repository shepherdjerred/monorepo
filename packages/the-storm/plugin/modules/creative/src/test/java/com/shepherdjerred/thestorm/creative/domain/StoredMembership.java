package com.shepherdjerred.thestorm.creative.domain;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * One owner holding every listed plot, with one stored role map and the owner's friends setting. A
 * test fixture for checks that read stored roles only.
 */
record StoredMembership(
    UUID owner,
    List<PlotId> plots,
    Map<UUID, PlotRole> access,
    boolean friendsTrusted,
    List<List<PlotId>> clusters)
    implements PlotMembership {

  @Override
  public Optional<UUID> owner(PlotId id) {
    return plots.contains(id) ? Optional.of(owner) : Optional.empty();
  }

  @Override
  public Map<UUID, PlotRole> access(PlotId id) {
    return plots.contains(id) ? access : Map.of();
  }

  @Override
  public boolean friendsTrusted(PlotId id) {
    return friendsTrusted;
  }

  @Override
  public Set<PlotFlag> flags(PlotId id) {
    return Set.of();
  }

  @Override
  public boolean marked(PlotId id) {
    return plots.contains(id);
  }
}
