package com.shepherdjerred.thestorm.creative.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** Which plots are kept from an older map and which belong to the current world. */
final class PlotViewsTest {

  private static final PlotId ID = new PlotId(2, 1);
  private static final UUID BUILDER = UUID.fromString("00000000-0000-4000-8000-000000000001");
  private static final UUID NEWCOMER = UUID.fromString("00000000-0000-4000-8000-000000000002");
  private static final RecoveredPlot FORMER = plot(new PlotId(-7, 4), BUILDER.toString());
  private static final RecoveredPlot SOMEONE_ELSES_CELL =
      plot(ID, "00000000-0000-4000-8000-000000000003");
  private static final PlotCatalog OWNED = catalog(plot(ID, BUILDER.toString()));
  private static final PlotCatalog UNOWNED = catalog(plot(ID, ""));
  private static final PlotCatalog EMPTY = catalog();

  @Test
  @DisplayName("a catalog plot is old while its owner or staff keep it")
  void aCatalogPlotIsOldWhileItsOwnerOrStaffKeepIt() {
    assertThat(old(OWNED, Optional.empty())).isTrue();
    assertThat(old(UNOWNED, Optional.empty())).isTrue();
    assertThat(old(OWNED, Optional.of(row(Optional.empty(), false, false)))).isTrue();
  }

  @Test
  @DisplayName("a staff-held build is old without a catalog row")
  void aStaffHeldBuildIsOldWithoutACatalogRow() {
    assertThat(old(EMPTY, Optional.of(row(Optional.empty(), false, true)))).isTrue();
  }

  @Test
  @DisplayName("a catalog owner's build is old in a cell staff moved it to")
  void aMovedBuildIsOld() {
    var moved = Optional.of(row(Optional.of(BUILDER), false, false));
    assertThat(old(catalog(FORMER), moved)).isTrue();
    assertThat(old(catalog(FORMER, SOMEONE_ELSES_CELL), moved)).isTrue();
  }

  @Test
  @DisplayName("a plot its player claimed is current, even for a catalog owner")
  void aClaimIsCurrent() {
    var claimed = Optional.of(row(Optional.of(BUILDER), true, false));
    assertThat(old(OWNED, claimed)).isFalse();
    assertThat(old(catalog(FORMER), claimed)).isFalse();
    assertThat(old(OWNED, Optional.of(row(Optional.of(NEWCOMER), true, false)))).isFalse();
  }

  @Test
  @DisplayName("a plot staff give to a new player is current")
  void aNewPlayersPlotIsCurrent() {
    assertThat(old(OWNED, Optional.of(row(Optional.of(NEWCOMER), false, false)))).isFalse();
  }

  private static boolean old(PlotCatalog catalog, Optional<StoredClaim> stored) {
    return PlotViews.fromOlderMap(PlotViews.resolve(ID, catalog.get(ID), stored), catalog);
  }

  private static PlotCatalog catalog(RecoveredPlot... plots) {
    return PlotCatalog.of(List.of(plots));
  }

  private static RecoveredPlot plot(PlotId id, String owner) {
    return new RecoveredPlot(id.text(), owner, List.of());
  }

  private static StoredClaim row(Optional<UUID> owner, boolean claimed, boolean staffHeld) {
    return new StoredClaim(
        ID,
        owner,
        false,
        claimed,
        "",
        "",
        Map.of(),
        Set.of(),
        PlotSurface.DEFAULT,
        Optional.empty(),
        staffHeld,
        true);
  }
}
