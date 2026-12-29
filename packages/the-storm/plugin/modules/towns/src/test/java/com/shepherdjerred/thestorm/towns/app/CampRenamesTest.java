package com.shepherdjerred.thestorm.towns.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownNames;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

/** Generated camp names become the founder's account name when the directory knows them. */
final class CampRenamesTest {

  @Test
  void aKnownOwnerRenamesTheCamp() {
    var owner = UUID.randomUUID();
    var state = new TownsState(new RegionIndex(List.of()));
    var camp = generated(owner);
    state.addTown(camp);
    var store = new FakeTownsStore();

    var renamed = CampRenames.apply(state, store, directory(owner, "Lincbuggy"), ignored -> {});
    assertThat(store.pending()).isEqualTo(1);
    assertThat(state.town(camp.id()).orElseThrow().name()).isEqualTo(camp.name());
    store.succeed();

    assertThat(renamed.join()).isEqualTo(1);
    assertThat(store.snapshot().towns())
        .singleElement()
        .extracting(Town::name)
        .isEqualTo("Lincbuggy");
    assertThat(state.town(camp.id()).orElseThrow().name()).isEqualTo("Lincbuggy");
  }

  @Test
  void aMissingOwnerLeavesTheGeneratedName() {
    var owner = UUID.randomUUID();
    var state = new TownsState(new RegionIndex(List.of()));
    var camp = generated(owner);
    state.addTown(camp);
    var notes = new StringBuilder();
    var store = new FakeTownsStore();

    var renamed =
        CampRenames.apply(state, store, directory(UUID.randomUUID(), "Other"), notes::append);

    assertThat(store.pending()).isZero();
    assertThat(renamed.join()).isZero();
    assertThat(state.town(camp.id()).orElseThrow().name()).isEqualTo(camp.name());
    assertThat(notes).contains(camp.name());
  }

  private static Town generated(UUID owner) {
    var id = UUID.randomUUID();
    return Town.camp(id, TownNames.campName(id), Instant.EPOCH, owner);
  }

  private static PlayerDirectory directory(UUID id, String name) {
    var known = new KnownPlayer(id, name, Instant.EPOCH);
    return new PlayerDirectory() {
      @Override
      public CompletableFuture<Optional<KnownPlayer>> byName(String ignored) {
        return CompletableFuture.completedFuture(Optional.empty());
      }

      @Override
      public CompletableFuture<Optional<KnownPlayer>> byId(UUID uuid) {
        return CompletableFuture.completedFuture(
            uuid.equals(id) ? Optional.of(known) : Optional.empty());
      }
    };
  }
}
