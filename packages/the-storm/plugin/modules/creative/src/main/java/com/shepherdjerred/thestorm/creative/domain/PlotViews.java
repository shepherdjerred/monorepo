package com.shepherdjerred.thestorm.creative.domain;

import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Merges the historical catalog with one stored row. The catalog file is never an input to write.
 */
public final class PlotViews {

  private PlotViews() {}

  /**
   * Whether {@code view} is a plot kept from an older map: one staff hold because nobody is
   * identified as its owner, or one its owner in the catalog still holds from back then. Claiming
   * it again, or assigning it to someone else, makes it current.
   */
  public static boolean fromOlderMap(PlotView view, Optional<RecoveredPlot> catalog) {
    if (view.staffHeld()) {
      return true;
    }
    var catalogOwner = catalog.flatMap(RecoveredPlot::ownerId);
    return catalogOwner.isPresent() && catalogOwner.equals(view.owner()) && !view.countsTowardCap();
  }

  public static PlotView resolve(
      PlotId id, Optional<RecoveredPlot> catalog, Optional<StoredClaim> stored) {
    var catalogOwner = catalog.flatMap(RecoveredPlot::ownerId);
    var staffHeld = catalog.isPresent() && catalog.orElseThrow().owner().isBlank();
    if (stored.isEmpty()) {
      return new PlotView(
          id,
          catalogOwner,
          "",
          "",
          Map.of(),
          staffHeld,
          false,
          Set.of(),
          PlotSurface.DEFAULT,
          true);
    }
    var row = stored.orElseThrow();
    if (row.released()) {
      return new PlotView(
          id,
          Optional.empty(),
          row.name(),
          row.description(),
          Map.of(),
          false,
          false,
          Set.of(),
          PlotSurface.DEFAULT,
          true);
    }
    if (row.staffHeld()) {
      return new PlotView(
          id,
          Optional.empty(),
          row.name(),
          row.description(),
          row.access(),
          true,
          false,
          row.flags(),
          row.surface(),
          row.friendsTrusted());
    }
    if (row.owner().isPresent()) {
      return new PlotView(
          id,
          row.owner(),
          row.name(),
          row.description(),
          row.access(),
          false,
          row.countsTowardCap(),
          row.flags(),
          row.surface(),
          row.friendsTrusted());
    }
    return new PlotView(
        id,
        catalogOwner,
        row.name(),
        row.description(),
        row.access(),
        staffHeld,
        false,
        row.flags(),
        row.surface(),
        row.friendsTrusted());
  }
}
