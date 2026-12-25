package com.shepherdjerred.thestorm.towns.domain.protection;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.towns.app.ParcelBook;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageConfig;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelDefinition;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelKind;
import com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class SpawnShopAccessTest {
  @Test
  void shippedSpawnAndASharedShopRespectTheirInteractionBoundaries() {
    var content = Path.of("../../../server/owned/plugins/TheStorm");
    var regions =
        new RegionIndex(
            ConfigFiles.load(content.resolve("towns.yml"), TownsConfig.class).regions());
    var state = new TownsState(regions);
    var firstOwner = UUID.randomUUID();
    var secondOwner = UUID.randomUUID();
    var shared =
        new ParcelDefinition(
            "shared-shop",
            "Shared shop",
            ParcelKind.PERMANENT_SHOP,
            new Cuboid("world", new BlockCorner(90, 60, -101), new BlockCorner(113, 90, -78)),
            Set.of(firstOwner, secondOwner),
            "A jointly owned shop on Spawn land.",
            0);
    state.attachParcels(
        new ParcelBook(new ParcelsConfig(List.of(shared)), InstantSource.fixed(Instant.EPOCH)));
    var conservation = ConfigFiles.load(content.resolve("heritage.yml"), HeritageConfig.class);
    state.attachHeritage(new HeritageIndex(conservation.sites()));
    var policy = new ProtectionEngine(state, ignored -> true);
    var visitor = Actor.player(UUID.randomUUID());
    var door = new Act(Action.INTERACT, Subject.DOOR);
    var spawn = state.landAt("world", 0, 70, 0);
    var shop = state.landAt("world", 93, 64, -87);
    var parcel = ((Land.ParcelLand) shop.underlyingLand()).parcel();
    assertThat(parcel.definition().id()).isEqualTo("shared-shop");
    assertThat(parcel.owners()).hasSize(2);
    var spawnRegion = new Land.RegionLand(regions.byId("spawn").orElseThrow());
    assertNobodySleeps(policy, parcel.owners(), spawn);
    assertNobodySleeps(policy, parcel.owners(), shop);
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

  private static void assertNobodySleeps(ProtectionEngine policy, Set<UUID> owners, Land spawn) {
    var bed = new Act(Action.INTERACT, Subject.BED);
    for (var owner : owners) {
      assertThat(policy.decide(Actor.player(owner), bed, spawn).isAllowed()).isFalse();
    }
    assertThat(policy.decide(Actor.player(UUID.randomUUID()), bed, spawn).isAllowed()).isFalse();
  }

  private static void assertOwnersAllowed(
      ProtectionEngine policy, Set<UUID> owners, Act use, Land shop) {
    for (var owner : owners) {
      assertThat(policy.decide(Actor.player(owner), use, shop).isAllowed())
          .as("owner %s", use)
          .isTrue();
    }
  }
}
