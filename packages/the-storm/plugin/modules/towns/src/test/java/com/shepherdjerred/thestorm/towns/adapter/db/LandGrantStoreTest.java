package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.townA;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class LandGrantStoreTest {
  @Test
  void timedHomeGrantAndPredecessorAreCommittedTogetherAndReassignmentEndsAccess(
      @TempDir Path directory) {
    try (var db = StormDatabase.open(directory.resolve("access.db"))) {
      db.migrate("towns", getClass().getClassLoader());
      var store = new JooqTownsStore(db, InstantSource.system());
      store.createTown(townA()).join();
      var claim = claim(TOWN_A, 10, 20).withFlag(ClaimFlag.FRIENDS, false);
      store.addClaim(claim, FOUNDED).join();
      var settings = TownCharter.Preset.STANDARD.charter();
      var custom = settings.with(TownCharter.Rule.STORAGE, true);
      store.editLand(new LandEdit.Settings(TOWN_A, settings, custom)).join();
      store.editLand(new LandEdit.Zone(TOWN_A, claim.chunk(), LandZone.OPEN, LandZone.LOT)).join();
      var home = claim.withResident(Optional.of(MEMBER));
      store.saveClaim(home).join();
      var receipt =
          new LandReceipt(
              new LandReceipt.Key(TOWN_A, NOMAD, LandReceipt.Kind.HOME, Optional.of(claim.chunk())),
              new LandReceipt.Version(UUID.randomUUID(), MEMBER, FOUNDED, Optional.empty()),
              new LandReceipt.Terms(Optional.of(FOUNDED.plusSeconds(60)), false, ""));
      var allowed = home.withTrust(NOMAD, true);
      store.saveAccess(receipt, Optional.of(allowed)).join();
      var state = new TownsState(new RegionIndex(List.of()));
      state.load(store.loadAll().join());
      assertThat(state.zone(claim.chunk())).isEqualTo(LandZone.LOT);
      assertThat(state.charter(TOWN_A)).isEqualTo(custom);
      assertThat(state.claimAt(claim.chunk())).contains(allowed);
      state.attachClock(InstantSource.fixed(FOUNDED));
      var build = new Act(Action.BUILD, Subject.BLOCK);
      assertThat(state.trustOf(NOMAD, allowed, build)).isEqualTo(TrustLevel.TRUSTED);
      state.attachClock(InstantSource.fixed(FOUNDED.plusSeconds(60)));
      assertThat(state.trustOf(NOMAD, allowed, build)).isEqualTo(TrustLevel.OUTSIDER);
      var stale =
          new LandReceipt(
              new LandReceipt.Key(TOWN_A, NOMAD, LandReceipt.Kind.HOME, receipt.chunk()),
              new LandReceipt.Version(UUID.randomUUID(), MEMBER, FOUNDED, Optional.empty()),
              new LandReceipt.Terms(Optional.empty(), true, ""));
      assertThatThrownBy(() -> store.saveAccess(stale, Optional.of(home)).join())
          .isInstanceOf(CompletionException.class)
          .hasRootCauseMessage("Grant changed during review");
      assertThat(store.landReceipt(stale.operation()).join()).isEmpty();
      assertThat(store.loadAll().join().claims()).containsExactly(allowed);
      var revoked =
          new LandReceipt(
              new LandReceipt.Key(TOWN_A, NOMAD, LandReceipt.Kind.HOME, receipt.chunk()),
              new LandReceipt.Version(
                  UUID.randomUUID(), MEMBER, FOUNDED, Optional.of(receipt.operation())),
              new LandReceipt.Terms(Optional.empty(), true, ""));
      store.saveAccess(revoked, Optional.of(home)).join();
      assertThat(store.landReceipt(revoked.operation()).join()).contains(revoked);
      assertThat(store.landReceipt(revoked.previous().orElseThrow()).join()).contains(receipt);
      store.saveClaim(home.withResident(Optional.of(OWNER))).join();
      assertThat(store.loadAll().join().land().grants()).isEmpty();
      assertThat(store.landReceipt(receipt.operation()).join()).contains(receipt);
    }
  }
}
