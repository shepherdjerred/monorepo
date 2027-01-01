package com.shepherdjerred.thestorm.creative.domain;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/** Recovered plots keyed by id. Empty cells are absent; they are claimable. */
public final class PlotCatalog {

  private final Map<PlotId, RecoveredPlot> byId;
  private final Set<UUID> owners;

  private PlotCatalog(Map<PlotId, RecoveredPlot> byId) {
    this.byId = byId;
    this.owners =
        byId.values().stream()
            .flatMap(plot -> plot.ownerId().stream())
            .collect(Collectors.toUnmodifiableSet());
  }

  /** Rejects a repeated id. Insertion order is the file order. */
  public static PlotCatalog of(List<RecoveredPlot> plots) {
    var byId = new LinkedHashMap<PlotId, RecoveredPlot>();
    for (var plot : plots) {
      if (byId.put(plot.plotId(), plot) != null) {
        throw new IllegalArgumentException("duplicate creative plot: " + plot.id());
      }
    }
    return new PlotCatalog(Map.copyOf(byId));
  }

  public Optional<RecoveredPlot> get(PlotId id) {
    return Optional.ofNullable(byId.get(id));
  }

  /** Whether {@code player} held any plot in the snapshot, in whichever cell. */
  public boolean hasOwner(UUID player) {
    return owners.contains(player);
  }

  public int size() {
    return byId.size();
  }

  /** Every recovered plot. Empty cells are not here. */
  public Collection<RecoveredPlot> plots() {
    return byId.values();
  }
}
