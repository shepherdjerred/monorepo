package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.adapter.db.generated.Tables.TOWNS_LEASES;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.PlayerTownExtras;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.TownDirectoryEntry;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.pvp.PvpSetting;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqTownAnalyticsReadTest {

  private static final Instant NOW = Instant.parse("2026-10-05T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CAROL = new UUID(0, 3);
  private static final UUID DAVE = new UUID(0, 4);
  private static final UUID TOWN_ID = new UUID(1, 1);
  private static final UUID CAMP_ID = new UUID(1, 2);
  private static final UUID HERITAGE_ID = new UUID(1, 3);

  @TempDir Path directory;

  private StormDatabase database;
  private JooqTownsStore townsStore;
  private JooqPvpStore pvpStore;
  private JooqTownAnalyticsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("towns-analytics.db"));
    database.migrate("towns", JooqTownAnalyticsReadTest.class.getClassLoader());
    townsStore = new JooqTownsStore(database);
    pvpStore = new JooqPvpStore(database);
    stats = new JooqTownAnalyticsRead(database, InstantSource.fixed(NOW));
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private void insertLease(String parcelId, UUID owner, Instant paidThrough, String state)
      throws Exception {
    await(
        database.write(dsl ->
            dsl.insertInto(TOWNS_LEASES)
                .set(TOWNS_LEASES.PARCEL_ID, parcelId)
                .set(TOWNS_LEASES.OWNER_ID, owner.toString())
                .set(TOWNS_LEASES.PAID_THROUGH, paidThrough.toEpochMilli())
                .set(TOWNS_LEASES.STATE, state)
                .execute()));
  }

  @Test
  void emptyDatabaseReturnsEmptyDirectoryAndDefaults() throws Exception {
    assertThat(await(stats.directory())).isEmpty();
    assertThat(await(stats.knownPlayers())).isEmpty();
    assertThat(await(stats.playerExtras(ALICE, NOW))).isEqualTo(new PlayerTownExtras(null, 0));
  }

  @Test
  void directoryClassifiesKindsComputesClaimCenterAndCountsActiveLeases() throws Exception {
    var town =
        Town.found(TOWN_ID, "Riverdale", NOW, ALICE)
            .withMember(BOB, TownRole.MEMBER)
            .withGovernorLevel(3);
    var camp = Town.camp(CAMP_ID, "CarolCamp", NOW.plusSeconds(10), CAROL);
    var heritage = Town.historical(HERITAGE_ID, "OldHaven", NOW.plusSeconds(20));

    await(townsStore.createTown(town));
    await(townsStore.createTown(camp));
    await(townsStore.createTown(heritage));

    await(
        townsStore.addClaim(
            new Claim(new ChunkPos("world", 0, 2), TOWN_ID, ClaimFlags.none()), NOW));
    await(
        townsStore.addClaim(
            new Claim(new ChunkPos("world", 2, 4), TOWN_ID, ClaimFlags.none()),
            NOW.plusSeconds(5)));

    insertLease("market_1", ALICE, NOW.plusSeconds(3600), "HELD");
    insertLease("market_2", BOB, NOW.minusSeconds(1), "HELD");
    insertLease("market_3", CAROL, NOW.plusSeconds(3600), "RESETTING");

    assertThat(await(stats.directory()))
        .containsExactly(
            new TownDirectoryEntry(
                TOWN_ID, "Riverdale", "town", 3, NOW, ALICE, 2, 2, "world", 24, 56, 1),
            new TownDirectoryEntry(
                CAMP_ID,
                "CarolCamp",
                "camp",
                0,
                NOW.plusSeconds(10),
                CAROL,
                1,
                0,
                null,
                null,
                null,
                0),
            new TownDirectoryEntry(
                HERITAGE_ID,
                "OldHaven",
                "heritage",
                0,
                NOW.plusSeconds(20),
                null,
                0,
                0,
                null,
                null,
                null,
                0));
    assertThat(await(stats.knownPlayers())).containsExactlyInAnyOrder(ALICE, BOB, CAROL);
  }

  @Test
  void playerExtrasReportsPvpPreferenceAndActiveMarketParcels() throws Exception {
    await(pvpStore.save(ALICE, new PvpSetting(true, NOW)));
    await(pvpStore.save(BOB, new PvpSetting(false, NOW)));

    insertLease("market_a", ALICE, NOW.plusSeconds(3600), "HELD");
    insertLease("market_b", BOB, NOW.minusSeconds(10), "HELD");
    insertLease("market_c", CAROL, NOW.plusSeconds(3600), "RESETTING");

    assertThat(await(stats.playerExtras(ALICE, NOW)))
        .isEqualTo(new PlayerTownExtras(Boolean.TRUE, 1));
    assertThat(await(stats.playerExtras(BOB, NOW)))
        .isEqualTo(new PlayerTownExtras(Boolean.FALSE, 0));
    assertThat(await(stats.playerExtras(CAROL, NOW))).isEqualTo(new PlayerTownExtras(null, 0));
    assertThat(await(stats.playerExtras(DAVE, NOW))).isEqualTo(new PlayerTownExtras(null, 0));
  }
}
