package com.shepherdjerred.thestorm.towns.domain.protection;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.towns.app.ParcelBook;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageConfig;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class SpawnShopAccessTest {
  @Test
  void shippedSpawnAndSharedShopRespectTheirInteractionBoundaries() {
    var content = Path.of("../../../server/owned/plugins/TheStorm");
    var regions =
        new RegionIndex(
            ConfigFiles.load(content.resolve("towns.yml"), TownsConfig.class).regions());
    var state = new TownsState(regions);
    var holdings = ConfigFiles.load(content.resolve("parcels.yml"), ParcelsConfig.class);
    state.attachParcels(new ParcelBook(holdings, InstantSource.fixed(Instant.EPOCH)));
    var conservation = ConfigFiles.load(content.resolve("heritage.yml"), HeritageConfig.class);
    state.attachHeritage(new HeritageIndex(conservation.sites()));
    var policy = new ProtectionEngine(state, ignored -> true);
    var visitor = Actor.player(UUID.randomUUID());
    var door = new Act(Action.INTERACT, Subject.DOOR);
    var spawn = state.landAt("world", 0, 70, 0);
    var shop = state.landAt("world", 93, 64, -87);
    var parcel = ((Land.ParcelLand) shop.underlyingLand()).parcel();
    assertThat(parcel.definition().id()).isEqualTo("anteron-zah-shop");
    assertThat(parcel.owners()).hasSize(2);
    var spawnRegion = new Land.RegionLand(regions.byId("spawn").orElseThrow());
    var sharedSwitches =
        List.of(
            new Act(Action.INTERACT, Subject.BUTTON),
            new Act(Action.INTERACT, Subject.LEVER),
            new Act(Action.INTERACT, Subject.PRESSURE_PLATE),
            new Act(Action.INTERACT, Subject.TRIPWIRE));
    var restrictedUses =
        List.of(
            new Act(Action.INTERACT, Subject.TRAPDOOR),
            new Act(Action.INTERACT, Subject.FENCE_GATE),
            new Act(Action.INTERACT, Subject.BELL),
            new Act(Action.INTERACT, Subject.SIGN),
            new Act(Action.INTERACT, Subject.BLOCK),
            new Act(Action.USE_REDSTONE, Subject.REDSTONE_COMPONENT),
            new Act(Action.INTERACT_ENTITY, Subject.VEHICLE),
            new Act(Action.OPEN_CONTAINER, Subject.CONTAINER));
    for (var land : List.of(spawn, spawnRegion, shop, shop.underlyingLand())) {
      var isShop = land.underlyingLand() instanceof Land.ParcelLand;
      assertThat(policy.decide(visitor, door, land).isAllowed())
          .as("visitor door on %s", isShop ? "shop" : "spawn")
          .isEqualTo(!isShop);
      for (var use : sharedSwitches) {
        assertThat(policy.decide(visitor, use, land).isAllowed())
            .as("visitor %s on %s", use, isShop ? "shop" : "spawn")
            .isTrue();
      }
      for (var use : restrictedUses) {
        assertThat(policy.decide(visitor, use, land).isAllowed()).as("visitor %s", use).isFalse();
        assertOwnersAllowed(policy, parcel.owners(), use, shop);
      }
      assertOwnersAllowed(policy, parcel.owners(), door, shop);
      assertThat(
              policy
                  .decide(visitor, new Act(Action.TELEPORT_INTO, Subject.LOCATION), land)
                  .isAllowed())
          .isTrue();
    }
  }

  private static void assertOwnersAllowed(
      ProtectionEngine policy, java.util.Set<UUID> owners, Act use, Land shop) {
    for (var owner : owners) {
      assertThat(policy.decide(Actor.player(owner), use, shop).isAllowed())
          .as("owner %s", use)
          .isTrue();
    }
  }
}
