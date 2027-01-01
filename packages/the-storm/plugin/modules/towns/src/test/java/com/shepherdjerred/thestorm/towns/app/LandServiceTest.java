package com.shepherdjerred.thestorm.towns.app;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.ASSISTANT;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.FOUNDED;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.WORLD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.chunk;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.claim;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.townA;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.townB;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.StaffLandService.Square;
import com.shepherdjerred.thestorm.towns.domain.claiming.AutoClaim;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAllowance;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPolicy;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.claiming.ExpansionPolicy;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import java.time.InstantSource;
import java.util.List;
import java.util.OptionalInt;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class LandServiceTest {
  private final Observed events = new Observed();

  private static final class Observed implements TownEvents {
    private final java.util.ArrayList<Decision> decisions = new java.util.ArrayList<>();

    @Override
    public void leadershipChanged(java.util.UUID town, java.util.UUID actor, Decision decision) {
      assertThat(town).isEqualTo(TOWN_A);
      assertThat(actor).isIn(OWNER, ASSISTANT);
      decisions.add(decision);
    }

    @Override
    public void removed(java.util.UUID town) {}

    @Override
    public void landChanged(java.util.UUID town) {}

    @Override
    public void reloaded() {}
  }

  private final FakeTownsStore store = new FakeTownsStore();
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final ExpansionPolicy expansion =
      new ExpansionPolicy(
          new ExpansionPolicy.Distances(10, 15, 20),
          10,
          new ExpansionPolicy.NetherRoute("world_nether", 1),
          List.of(1500, 5000, 10000));
  private final TownService towns =
      new TownService(
          new Settling(
              state,
              store,
              new Clocks(
                  InstantSource.fixed(FOUNDED),
                  new SplittableRandom(7),
                  Runnable::run,
                  failure -> {
                    throw new AssertionError(failure);
                  }),
              events),
          new Claiming(
              new ClaimPolicy(
                  Set.of(WORLD, "skylands"),
                  2,
                  new ClaimAllowance(16, List.of(34, 84, 184, 334, 484)),
                  Set.of(),
                  new AutoClaim(8),
                  expansion)),
          player -> OptionalInt.empty());
  private final LandService land = towns.land();

  private static <T> T ok(Result<T, ?> result) {
    return result.fold(
        value -> value,
        errors -> {
          throw new AssertionError(errors);
        });
  }

  @Test
  void staffOverrideWaivesSpacingAndAttachmentButNeverTakesExistingLand() {
    store.seed(townA(), claim(TOWN_A, 0, 0));
    store.seed(townB(), claim(TOWN_B, 15, 0));
    state.load(store.snapshot());
    var staff = towns.staffLand();
    var operation = StaffLandService.Operation.CLAIM;
    assertThat(
            staff.preview(
                new StaffLandService.Selection(
                    operation, townA().name(), new Square(chunk(14, 0), 0), false)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.NotAdjacent())));
    assertThat(
            staff
                .preview(
                    new StaffLandService.Selection(
                        operation, townA().name(), new Square(chunk(14, 0), 0), true))
                .isOk())
        .isTrue();
    assertThat(
            staff.preview(
                new StaffLandService.Selection(
                    operation, townA().name(), new Square(chunk(15, 0), 0), true)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.AlreadyClaimed(TOWN_B))));
    assertThat(
            staff.preview(
                new StaffLandService.Selection(
                    operation, townA().name(), new Square(chunk(1, 0), 0), false)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.TooCloseToTown(TOWN_B, 14))));
  }

  @Test
  void staffPreviewRejectsChangedSquareAndPublishesAfterCommit() {
    store.seed(townA(), claim(TOWN_A, 0, 0));
    state.load(store.snapshot());
    var staff = towns.staffLand();
    var selection =
        new StaffLandService.Selection(
            StaffLandService.Operation.CLAIM, townA().name(), new Square(chunk(1, 0), 1), false);
    var original = ok(staff.preview(selection));

    ok(towns.claim(OWNER, chunk(1, 0)));
    store.succeed();
    assertThat(staff.apply(original))
        .isEqualTo(Result.err(List.of(new ClaimProblem.ChangedPreview())));
    var refreshed = ok(staff.preview(selection));
    var write = ok(staff.apply(refreshed));
    assertThat(write.saved()).isNotDone();
    assertThat(state.claimCount(TOWN_A)).isEqualTo(2);
    store.succeed();
    assertThat(write.saved()).isCompleted();
    assertThat(state.claimCount(TOWN_A)).isEqualTo(9);
  }

  @ParameterizedTest
  @CsvSource({"14,true,true", "15,false,true", "20,false,true", "21,false,false"})
  void fixedCoreDistancesIncludeDiagonals(int distance, boolean blocked, boolean warning) {
    store.seed(townA());
    store.seed(townB(), claim(TOWN_B, -distance, distance));
    state.load(store.snapshot());
    var plan = land.preview(OWNER, chunk(0, 0), 0);
    assertThat(plan.isOk()).isEqualTo(!blocked);
    assertThat(land.neighbor(OWNER, chunk(0, 0)).isPresent()).isEqualTo(warning);
    assertThat(land.preview(OWNER, new ChunkPos("skylands", 0, 0), 0).isOk()).isTrue();
  }

  @ParameterizedTest
  @CsvSource({"false,9,false", "false,10,true", "true,2,false", "true,3,true"})
  void otherLandHasItsOwnMinimum(boolean camp, int distance, boolean allowed) {
    state.addTown(townA());
    state.addTown(camp ? Town.camp(TOWN_B, "Bastion", FOUNDED, OTHER_TOWN_OWNER) : townB());
    state.addClaim(claim(TOWN_B, 30, 30));
    state.addClaim(claim(TOWN_B, distance, distance));
    assertThat(land.preview(OWNER, chunk(0, 0), 0).isOk()).isEqualTo(allowed);
  }

  @Test
  void validateWholeSquareTogetherSkipOwnedAndNeverPartiallyGrant() {
    store.seed(townA(), claim(TOWN_A, 0, 0));
    state.load(store.snapshot());
    var plan = ok(land.preview(OWNER, chunk(1, 0), 1));
    assertThat(plan.additions()).hasSize(8);
    assertThat(land.preview(OWNER, chunk(2, 0), 1).isOk()).isTrue();
    assertThat(land.preview(OWNER, chunk(3, 0), 1).isOk()).isFalse();
    assertThat(land.preview(OWNER, chunk(1, 0), 2).isOk()).isFalse();
    assertThat(land.apply(ASSISTANT, plan).isOk()).isFalse();
    var write = ok(land.apply(OWNER, plan));
    assertThat(store.pending()).isEqualTo(1);
    assertThat(state.claimCount(TOWN_A)).isEqualTo(1);
    state.addTown(townB());
    assertThat(towns.claim(OTHER_TOWN_OWNER, chunk(8, 8)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.Busy())));
    assertThat(land.apply(OWNER, plan).isOk()).isFalse();
    store.fail();
    assertThat(write.saved()).isCompletedExceptionally();
    assertThat(state.claimCount(TOWN_A)).isEqualTo(1);
    ok(land.apply(OWNER, plan));
    store.succeed();
    assertThat(state.claimCount(TOWN_A)).isEqualTo(9);
    assertThat(land.apply(OWNER, plan).isOk()).isFalse();
  }

  @Test
  void competingFoundersCannotBothAcquireNearbyCenters() {
    store.seed(townA());
    store.seed(townB());
    state.load(store.snapshot());
    var first = ok(land.preview(MEMBER, chunk(0, 0), 0));
    var second = ok(land.preview(OTHER_TOWN_OWNER, chunk(14, 14), 0));
    ok(land.apply(MEMBER, first));
    assertThat(state.core(TOWN_A)).isEmpty();
    assertThat(land.apply(OTHER_TOWN_OWNER, second))
        .isEqualTo(Result.err(List.of(new ClaimProblem.Busy())));
    store.succeed();
    assertThat(state.core(TOWN_A)).contains(chunk(0, 0));
    assertThat(land.apply(OTHER_TOWN_OWNER, second))
        .isEqualTo(Result.err(List.of(new ClaimProblem.TooCloseToTown(TOWN_A, 14))));
    assertThat(state.core(TOWN_B)).isEmpty();
    assertThat(store.pending()).isZero();
  }

  @Test
  void netherPortalClearanceIsHeldForThePendingPurchaseOnly() {
    store.seed(townA(), claim(TOWN_A, 0, 0));
    state.load(store.snapshot());
    var spot = new ChunkPos("world_nether", 75, -75);
    var corner = new ChunkPos("world_nether", 76, -76);
    var plan = ok(land.outpost(OWNER, spot));
    assertThat(land.portalReserved(spot)).isFalse();
    var payment = new CompletableFuture<Boolean>();
    ok(land.purchase(OWNER, plan, (_, _, _) -> payment));
    assertThat(land.portalReserved(spot)).isTrue();
    assertThat(land.portalReserved(corner)).isTrue();
    assertThat(land.portalReserved(new ChunkPos("world_nether", 77, -75))).isFalse();
    assertThat(land.portalReserved(chunk(75, -75))).isFalse();
    assertThat(events.decisions).isEmpty();
    payment.complete(false);
    assertThat(land.portalReserved(corner)).isFalse();
    assertThat(events.decisions).isEmpty();
    ok(land.purchase(OWNER, plan, (_, _, _) -> CompletableFuture.completedFuture(true)));
    assertThat(events.decisions).containsExactly(TownEvents.Decision.OUTPOST);
    assertThat(land.portalReserved(spot)).isFalse();
    assertThat(state.claimAt(spot)).isPresent();
  }

  @Test
  void onlyCommittedPurchasesGrantLandAndSlots() {
    store.seed(townA(), claim(TOWN_A, 0, 0));
    state.load(store.snapshot());
    var location = new ChunkPos("skylands", 20, 20);
    assertThat(land.preview(OWNER, location, 0).isOk()).isFalse();
    assertThat(land.outpost(MEMBER, location).isOk()).isFalse();
    var plan = ok(land.outpost(ASSISTANT, location));
    assertThat(plan.outpost()).contains(new ClaimPlan.Slot(1, 1500));
    assertThat(land.apply(ASSISTANT, plan).isOk()).isFalse();
    var unpaid = new CompletableFuture<Boolean>();
    var result = ok(land.purchase(ASSISTANT, plan, (review, town, at) -> unpaid));
    assertThat(state.claimAt(location)).isEmpty();
    assertThat(state.land().paid(TOWN_A, "skylands")).isZero();
    unpaid.complete(false);
    assertThat(result).isCompletedWithValue(false);
    assertThat(state.claimAt(location)).isEmpty();
    assertThat(state.land().paid(TOWN_A, "skylands")).isZero();
    var paid =
        ok(
            land.purchase(
                ASSISTANT, plan, (review, town, at) -> CompletableFuture.completedFuture(true)));
    assertThat(paid).isCompletedWithValue(true);
    assertThat(state.claimAt(location)).isPresent();
    assertThat(state.land().paid(TOWN_A, "skylands")).isEqualTo(1);
    assertThat(ok(land.outpost(OWNER, new ChunkPos("skylands", 40, 40))).outpost())
        .contains(new ClaimPlan.Slot(2, 5000));
    assertThat(ok(land.outpost(OWNER, chunk(40, 40))).outpost())
        .contains(new ClaimPlan.Slot(1, 1500));
    assertThat(land.outpost(OWNER, new ChunkPos("world_nether", 0, 75)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.PublicRoute())));
    assertThat(land.outpost(OWNER, new ChunkPos("world_nether", 75, 75)).isOk()).isTrue();
    assertThat(land.outpost(OWNER, new ChunkPos("world_the_end", 75, 75)).isOk()).isFalse();
    assertThat(towns.unclaim(OWNER, chunk(0, 0)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.FixedCenter())));
  }

  @Test
  void paidSlotsHaveAWorldLimitAndCanBeReusedAfterMerging() {
    store.seed(
        townA(),
        claim(TOWN_A, 0, 0),
        claim(TOWN_A, 2, 0),
        claim(TOWN_A, 5, 0),
        claim(TOWN_A, 7, 0));
    state.load(store.snapshot());
    state.land().purchased(TOWN_A, WORLD, 3);
    assertThat(land.outpost(OWNER, chunk(9, 0)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.NoSlot())));
    ok(towns.claim(MEMBER, chunk(1, 0)));
    store.succeed();
    assertThat(ok(land.outpost(OWNER, chunk(9, 0))).outpost()).contains(new ClaimPlan.Slot(3, 0));
  }

  @Test
  void plannedTownNeedsALotAndOnlyTheMayorCanChangeTheRules() {
    store.seed(townA(), claim(TOWN_A, 0, 0));
    state.load(store.snapshot());
    var rules = new Governance(towns.settling());
    var planned = TownCharter.Preset.PLANNED.charter();
    assertThat(rules.settings(ASSISTANT, planned)).isEqualTo(Result.err(Governance.Problem.MAYOR));
    var change = ok(rules.settings(OWNER, planned));
    ok(rules.confirm(OWNER, change));
    assertThat(events.decisions).isEmpty();
    store.fail();
    assertThat(events.decisions).isEmpty();
    ok(rules.confirm(OWNER, change));
    assertThat(state.charter(TOWN_A)).isEqualTo(TownCharter.Preset.STANDARD.charter());
    store.succeed();
    assertThat(state.charter(TOWN_A)).isEqualTo(planned);
    assertThat(events.decisions).containsExactly(TownEvents.Decision.TOWN_RULES);
    assertThat(land.preview(MEMBER, chunk(1, 0), 0).isOk()).isFalse();
    assertThat(land.preview(ASSISTANT, chunk(1, 0), 0).isOk()).isTrue();
    assertThat(towns.personal(MEMBER, chunk(0, 0)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.UnavailableHome())));
    assertThat(rules.zone(MEMBER, chunk(0, 0), LandZone.LOT))
        .isEqualTo(Result.err(Governance.Problem.LEADER));
    ok(rules.confirm(ASSISTANT, ok(rules.zone(ASSISTANT, chunk(0, 0), LandZone.LOT))));
    store.succeed();
    assertThat(events.decisions)
        .containsExactly(TownEvents.Decision.TOWN_RULES, TownEvents.Decision.HOME_ZONE);
    ok(towns.personal(MEMBER, chunk(0, 0)));
    store.succeed();
    assertThat(rules.zone(OWNER, chunk(0, 0), LandZone.RESERVED))
        .isEqualTo(Result.err(Governance.Problem.SHARED_ONLY));
    assertThat(state.claimAt(chunk(0, 0)).orElseThrow().resident()).contains(MEMBER);
    assertThat(rules.confirm(OWNER, change)).isEqualTo(Result.err(Governance.Problem.STALE));
  }

  @Test
  void previewIsInvalidatedByNeighborEvenWhenStillLegal() {
    state.addTown(townA());
    var plan = ok(land.preview(OWNER, chunk(0, 0), 1));
    state.addTown(townB());
    state.addClaim(claim(TOWN_B, 16, 16));
    assertThat(land.apply(OWNER, plan))
        .isEqualTo(Result.err(List.of(new ClaimProblem.ChangedPreview())));
    assertThat(state.claimCount(TOWN_A)).isZero();
  }

  @Test
  void disconnectedOutpostDoesNotBlockRemovalButAOneChunkBridgeDoes() {
    store.seed(
        townA(),
        claim(TOWN_A, 0, 0),
        claim(TOWN_A, 1, 0),
        claim(TOWN_A, 2, 0),
        claim(TOWN_A, 25, 0));
    state.load(store.snapshot());
    assertThat(towns.unclaim(OWNER, chunk(1, 0)))
        .isEqualTo(Result.err(List.of(new ClaimProblem.WouldDisconnect())));
    ok(towns.unclaim(OWNER, chunk(2, 0)));
    store.succeed();
    assertThat(state.claimCount(TOWN_A)).isEqualTo(3);
    assertThat(state.claimAt(chunk(25, 0))).isPresent();
  }
}
