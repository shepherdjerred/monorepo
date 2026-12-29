package com.shepherdjerred.thestorm.towns.adapter.archive;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import com.shepherdjerred.thestorm.towns.domain.parcel.PlotRecovery;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * New ownership survives packing, and existing version-one recovery archives migrate explicitly.
 */
final class AuxiliaryArchiveTest {
  private static final UUID OWNER = UUID.fromString("a35bbf91-d274-4e26-bc64-09d8c06a3c9d");
  private static final UUID OTHER = UUID.fromString("9cee5afe-e1e3-4c7a-83b1-eaf5fdcc96a0");
  private static final BlockPos CHEST = new BlockPos("world", 99, 64, -88);

  @Test
  void jointOwnersAndProvenanceSurviveVersionThree() {
    var lock =
        new Lock(
            UUID.randomUUID(),
            OWNER,
            Set.of(CHEST),
            Map.of(),
            Lock.Options.NONE,
            new Lock.Restoration(
                UUID.randomUUID(), "parcel:shared", Map.of(OWNER, "Anteron", OTHER, "Zah262")),
            com.shepherdjerred.thestorm.towns.domain.lock.LockSharing.DEFAULT);
    var encoded =
        AuxiliaryArchive.encode(new AuxiliaryArchive.Contents(3, new byte[] {1, 2}, List.of(lock)));
    var actual = AuxiliaryArchive.decode(encoded);
    assertThat(actual.version()).isEqualTo(3);
    assertThat(actual.shops()).containsExactly(1, 2);
    assertThat(actual.locks()).containsExactly(lock);
    var json = JsonMapper.builder().build();
    var legacy = (tools.jackson.databind.node.ObjectNode) json.readTree(encoded);
    legacy.put("version", 2);
    ((tools.jackson.databind.node.ObjectNode) legacy.get("locks").get(0)).remove("sharing");
    assertThat(AuxiliaryArchive.decode(json.writeValueAsBytes(legacy)).locks())
        .containsExactly(lock);
  }

  @Test
  void validVersionOneMigratesWithoutInventingHistoricalOwnership() {
    var ordinary = Lock.of(UUID.randomUUID(), OWNER, Set.of(CHEST), Lock.Options.NONE);
    var legacy =
        new AuxiliaryArchive.LegacyLock(
            ordinary.id(), OWNER, ordinary.blocks(), ordinary.trusted(), ordinary.options());
    var encoded =
        JsonMapper.builder()
            .build()
            .writeValueAsBytes(
                new AuxiliaryArchive.LegacyContents(1, new byte[] {3}, List.of(legacy)));
    var migrated = AuxiliaryArchive.decode(encoded);
    assertThat(migrated.version()).isEqualTo(3);
    assertThat(migrated.shops()).containsExactly(3);
    assertThat(migrated.locks()).containsExactly(ordinary);
  }

  @Test
  void legacyRecoveryPinsOnlyMatchingLiveLocksWithoutCopyingOtherPermissions() {
    var archived = Lock.of(UUID.randomUUID(), OWNER, Set.of(CHEST), Lock.Options.TOWN_SHARED);
    var town = Optional.of(UUID.randomUUID());
    var bound = archived.withSharing(LockSharing.DEFAULT.town(town, false));
    var otherId =
        Lock.of(UUID.randomUUID(), OWNER, Set.of(CHEST), Lock.Options.TOWN_SHARED)
            .withSharing(bound.sharing());
    var moved = bound.relocated(Set.of(new BlockPos("frontier", 10, 66, 30)));
    var snapshot = PlotRecovery.State.SNAPSHOT;
    for (var different :
        List.of(
            otherId,
            moved,
            bound.ownedBy(OTHER),
            bound.withTrust(OTHER, LockGrant.ADMIN),
            bound.withSharing(bound.sharing().town(town, true)),
            bound.withSharing(bound.sharing().nation(Optional.of(UUID.randomUUID()))))) {
      assertThat(recover(archived, snapshot, Map.of(different.id(), different)))
          .isEqualTo(archived);
    }
    assertThat(recover(archived, snapshot, Map.of())).isEqualTo(archived);
    assertThat(recover(archived, snapshot, Map.of(bound.id(), bound))).isEqualTo(bound);
    for (var state : List.of(PlotRecovery.State.PLACING, PlotRecovery.State.ROLLING_BACK)) {
      assertThat(recover(archived, state, Map.of(moved.id(), moved))).isEqualTo(bound);
    }
  }

  private static Lock recover(Lock saved, PlotRecovery.State state, Map<UUID, Lock> live) {
    var json = JsonMapper.builder().build();
    var root =
        (ObjectNode)
            json.readTree(
                AuxiliaryArchive.encode(
                    new AuxiliaryArchive.Contents(3, new byte[0], List.of(saved))));
    root.put("version", 2);
    ((ObjectNode) root.get("locks").get(0)).remove("sharing");
    var bytes = AuxiliaryArchive.migrateLocks(json.writeValueAsBytes(root), OWNER, state, live);
    return AuxiliaryArchive.decode(bytes.orElseThrow()).locks().getFirst();
  }

  @Test
  void versionTwoRequiresRestorationAndCannotSupplySharing() {
    var json = JsonMapper.builder().build();
    var ordinary = Lock.of(UUID.randomUUID(), OWNER, Set.of(CHEST), Lock.Options.NONE);
    var root =
        (ObjectNode)
            json.readTree(
                AuxiliaryArchive.encode(
                    new AuxiliaryArchive.Contents(3, new byte[0], List.of(ordinary))));
    root.put("version", 2);
    assertThatThrownBy(() -> AuxiliaryArchive.decode(json.writeValueAsBytes(root)))
        .isInstanceOf(IllegalStateException.class);
    var entry = (ObjectNode) root.get("locks").get(0);
    entry.remove("sharing");
    entry.remove("restoration");
    assertThatThrownBy(() -> AuxiliaryArchive.decode(json.writeValueAsBytes(root)))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void missingUnknownAndIncompleteVersionsFail() {
    assertThatThrownBy(
            () -> AuxiliaryArchive.decode("{}".getBytes(java.nio.charset.StandardCharsets.UTF_8)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() ->
            AuxiliaryArchive.decode(
                "{\"version\":4,\"shops\":\"\",\"locks\":[]}"
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8)))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() ->
            AuxiliaryArchive.decode(
                "{\"version\":1,\"shops\":\"\",\"locks\":[{}]}"
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8)))
        .isInstanceOf(IllegalStateException.class);
  }
}
