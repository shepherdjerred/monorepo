package com.shepherdjerred.thestorm.creative.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead.PlotSummary;
import com.shepherdjerred.thestorm.creative.domain.PlotGrid;
import com.shepherdjerred.thestorm.creative.domain.PlotId;
import com.shepherdjerred.thestorm.creative.domain.PlotRole;
import com.shepherdjerred.thestorm.creative.domain.PlotSurface;
import com.shepherdjerred.thestorm.creative.domain.StoredClaim;
import java.nio.file.Path;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqCreativeStatsReadTest {

  private static final String GENERATED = PlotSurface.GENERATED_BIOME;
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID RATER_1 = new UUID(0, 3);
  private static final UUID RATER_2 = new UUID(0, 4);
  private static final UUID FRIEND = new UUID(0, 5);
  private static final UUID DENIED = new UUID(0, 6);

  @TempDir Path directory;

  private StormDatabase database;
  private JooqClaimStore claimStore;
  private JooqReviewStore reviewStore;
  private JooqCreativeStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("creative-stats.db"));
    database.migrate("creative", JooqCreativeStatsReadTest.class.getClassLoader());
    claimStore = new JooqClaimStore(database);
    reviewStore = new JooqReviewStore(database);
    stats = new JooqCreativeStatsRead(database, PlotGrid.recovered());
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  @Test
  void emptyDatabaseReturnsNoPlots() throws Exception {
    assertThat(await(stats.allPlots(10))).isEmpty();
    assertThat(await(stats.playerPlots(ALICE))).isEmpty();
  }

  @Test
  void playerClaimExcludesRestoredStaffAndReleasedPlots() throws Exception {
    await(
        database.write(dsl -> {
          dsl.execute(
              "INSERT INTO creative_claims (plot_x, plot_z, owner, released, counts_toward_cap, name, description, staff_held) VALUES (1, 1, ?, 0, 0, '', '', 0)",
              ALICE.toString());
          dsl.execute(
              "INSERT INTO creative_claims (plot_x, plot_z, owner, released, counts_toward_cap, name, description, staff_held) VALUES (2, 1, ?, 1, 1, '', '', 0)",
              ALICE.toString());
          dsl.execute(
              "INSERT INTO creative_claims (plot_x, plot_z, owner, released, counts_toward_cap, name, description, staff_held) VALUES (3, 1, ?, 0, 1, '', '', 1)",
              ALICE.toString());
          return true;
        }));
    assertThat(await(stats.hasPlayerClaim(ALICE))).isFalse();
    await(
        database.write(dsl ->
            dsl.execute(
                "INSERT INTO creative_claims (plot_x, plot_z, owner, released, counts_toward_cap, name, description, staff_held) VALUES (4, 1, ?, 0, 1, '', '', 0)",
                ALICE.toString())));
    assertThat(await(stats.hasPlayerClaim(ALICE))).isTrue();
    assertThat(await(stats.hasPlayerClaim(BOB))).isFalse();
  }

  @Test
  void allPlotsAndPlayerPlotsJoinRatingsTrustWorldCenterAndFilterInactiveRows() throws Exception {
    var harbor = new PlotId(1, 1);
    var tower = new PlotId(2, 1);
    var garden = new PlotId(0, 0);
    var releasedPlot = new PlotId(3, 1);
    var staffPlot = new PlotId(4, 1);
    var unownedOverlay = new PlotId(5, 1);

    await(
        claimStore.save(
            new StoredClaim(
                harbor,
                Optional.of(ALICE),
                false,
                true,
                "Harbor",
                "Coastal dock",
                Map.of(FRIEND, PlotRole.TRUSTED, BOB, PlotRole.MEMBER, DENIED, PlotRole.DENIED),
                Set.of(),
                PlotSurface.DEFAULT.withBiome(Optional.of("minecraft:meadow")),
                Optional.empty(),
                false,
                true)));
    await(
        claimStore.save(
            new StoredClaim(
                tower,
                Optional.of(BOB),
                false,
                true,
                "Sky Tower",
                "",
                Map.of(FRIEND, PlotRole.TRUSTED),
                Set.of(),
                PlotSurface.DEFAULT,
                Optional.empty(),
                false,
                true)));
    await(
        claimStore.save(
            new StoredClaim(
                garden,
                Optional.of(ALICE),
                false,
                true,
                "",
                "",
                Map.of(),
                Set.of(),
                PlotSurface.DEFAULT,
                Optional.empty(),
                false,
                true)));
    await(
        claimStore.save(
            new StoredClaim(
                releasedPlot,
                Optional.of(ALICE),
                true,
                false,
                "Old",
                "Released",
                Map.of(),
                Set.of(),
                PlotSurface.DEFAULT,
                Optional.empty(),
                false,
                true)));
    await(
        claimStore.save(
            new StoredClaim(
                staffPlot,
                Optional.of(ALICE),
                false,
                false,
                "Staff",
                "Held",
                Map.of(),
                Set.of(),
                PlotSurface.DEFAULT,
                Optional.empty(),
                true,
                true)));
    await(
        claimStore.save(
            new StoredClaim(
                unownedOverlay,
                Optional.empty(),
                false,
                false,
                "Ruins",
                "Overlay",
                Map.of(),
                Set.of(),
                PlotSurface.DEFAULT,
                Optional.empty(),
                false,
                true)));

    // Harbor: avg 4.5 (2 ratings); Tower: avg 5.0 (1 rating); Garden: unrated (0.0, 0)
    await(reviewStore.rate(Optional.empty(), harbor, RATER_1, 5));
    await(reviewStore.rate(Optional.empty(), harbor, RATER_2, 4));
    await(reviewStore.rate(Optional.empty(), tower, RATER_1, 5));

    var expectedTower =
        new PlotSummary(2, 1, BOB, "Sky Tower", null, GENERATED, 137, 45, 5.0, 1, 1);
    var expectedHarbor =
        new PlotSummary(
            1, 1, ALICE, "Harbor", "Coastal dock", "minecraft:meadow", 45, 45, 4.5, 2, 2);
    var expectedGarden = new PlotSummary(0, 0, ALICE, null, null, GENERATED, -47, -47, 0.0, 0, 0);

    assertThat(await(stats.allPlots(10)))
        .containsExactly(expectedTower, expectedHarbor, expectedGarden);
    assertThat(await(stats.allPlots(2))).containsExactly(expectedTower, expectedHarbor);
    assertThat(await(stats.allPlots(0))).isEmpty();
    assertThat(await(stats.playerPlots(ALICE))).containsExactly(expectedHarbor, expectedGarden);
    assertThat(await(stats.playerPlots(BOB))).containsExactly(expectedTower);
  }
}
