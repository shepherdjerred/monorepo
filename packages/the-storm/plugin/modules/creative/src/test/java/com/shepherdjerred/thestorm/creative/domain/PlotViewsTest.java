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
  private static final Optional<RecoveredPlot> OWNED = catalog(BUILDER.toString());

  @Test
  @DisplayName("a catalog plot is old while its owner or staff keep it")
  void aCatalogPlotIsOldWhileItsOwnerOrStaffKeepIt() {
    assertThat(old(OWNED, Optional.empty())).isTrue();
    assertThat(old(catalog(""), Optional.empty())).isTrue();
    assertThat(old(OWNED, Optional.of(row(Optional.empty(), false, false)))).isTrue();
  }

  @Test
  @DisplayName("a staff-held build is old without a catalog row")
  void aStaffHeldBuildIsOldWithoutACatalogRow() {
    assertThat(old(Optional.empty(), Optional.of(row(Optional.empty(), false, true)))).isTrue();
  }

  @Test
  @DisplayName("a claim or a new owner makes a plot current")
  void aClaimOrANewOwnerMakesAPlotCurrent() {
    assertThat(old(OWNED, Optional.of(row(Optional.of(BUILDER), true, false)))).isFalse();
    assertThat(old(OWNED, Optional.of(row(Optional.of(NEWCOMER), false, false)))).isFalse();
    assertThat(old(Optional.empty(), Optional.of(row(Optional.of(NEWCOMER), true, false))))
        .isFalse();
  }

  private static boolean old(Optional<RecoveredPlot> catalog, Optional<StoredClaim> stored) {
    return PlotViews.fromOlderMap(PlotViews.resolve(ID, catalog, stored), catalog);
  }

  private static Optional<RecoveredPlot> catalog(String owner) {
    return Optional.of(new RecoveredPlot(ID.text(), owner, List.of()));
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
