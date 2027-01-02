package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.TownVisitStore;
import com.shepherdjerred.thestorm.towns.app.TownsSnapshot;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.visit.TownVisit;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.World;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.slf4j.helpers.NOPLogger;

final class VisitWatchTest {

  private static final UUID CAMP = UUID.fromString("00000000-0000-4000-8000-00000000000c");
  private static final LocalDate WEEK = LocalDate.of(2026, 11, 30);

  private final Saved saved = new Saved();
  private Instant now = Instant.parse("2026-12-02T18:00:00Z");
  private PlayerMock alice;
  private World world;
  private SealedWorlds sealed;
  private VisitWatch watch;

  @BeforeEach
  void start() {
    ServerMock server = MockBukkit.mock();
    world = server.addSimpleWorld(Fixtures.WORLD);
    alice = server.addPlayer("Alice");
    sealed = new SealedWorlds();
    var state = new TownsState(new RegionIndex(List.of()));
    state.reload(
        new TownsSnapshot(
            List.of(
                Fixtures.townA(),
                Fixtures.townB(),
                Town.camp(CAMP, "Camp", Fixtures.FOUNDED, Fixtures.TRUSTED_OUTSIDER)),
            List.of(claim(Fixtures.TOWN_A, 10), claim(Fixtures.TOWN_B, 12), claim(CAMP, 14))));
    watch =
        new VisitWatch(
            new VisitWatch.Places(server, state, sealed), saved, () -> now, NOPLogger.NOP_LOGGER);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void stayingForTwoLooksIsAVisit() {
    look(10);
    assertThat(saved.visits).isEmpty();
    look(10);
    assertThat(saved.visits).containsExactly(new TownVisit(Fixtures.TOWN_A, alice.getUniqueId()));
  }

  @Test
  void passingThroughIsNot() {
    look(10);
    look(12);
    look(20);
    look(12);
    look(20);
    assertThat(saved.visits).isEmpty();
  }

  @Test
  void aCampHasNoVisitors() {
    look(14);
    look(14);
    assertThat(saved.visits).isEmpty();
  }

  @Test
  void vanishedStaffAndMinigameWorldsAreIgnored() {
    PlayerVisibility.set(alice, true);
    look(10);
    look(10);
    PlayerVisibility.set(alice, false);
    sealed.seal(world);
    look(10);
    look(10);
    assertThat(saved.visits).isEmpty();
  }

  @Test
  void aNewWeekFinishesTheOneBefore() {
    look(20);
    look(20);
    now = Instant.parse("2026-12-07T08:00:00Z");
    look(20);
    assertThat(saved.finishedBefore).containsExactly(WEEK, WEEK.plusWeeks(1));
  }

  @Test
  void aWeekThatCouldNotBeFinishedIsTriedAgain() {
    saved.failing = true;
    look(20);
    saved.failing = false;
    look(20);
    look(20);
    assertThat(saved.finishedBefore).containsExactly(WEEK, WEEK);
  }

  private void look(int chunk) {
    alice.teleport(new Location(world, chunk * 16 + 8.5, 64, 8.5));
    watch.look();
  }

  private static Claim claim(UUID town, int chunk) {
    return new Claim(new ChunkPos(Fixtures.WORLD, chunk, 0), town, ClaimFlags.none());
  }

  private static final class Saved implements TownVisitStore {
    private final List<TownVisit> visits = new ArrayList<>();
    private final List<LocalDate> finishedBefore = new ArrayList<>();
    private boolean failing;

    @Override
    public CompletableFuture<Void> record(LocalDate week, Set<TownVisit> added) {
      visits.addAll(added);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> finishBefore(LocalDate week, Instant at) {
      finishedBefore.add(week);
      return failing
          ? CompletableFuture.failedFuture(new IllegalStateException("disk full"))
          : CompletableFuture.completedFuture(null);
    }
  }
}
