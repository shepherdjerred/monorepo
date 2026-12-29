package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlanner;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimSpacing;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.claiming.ExpansionPolicy;
import com.shepherdjerred.thestorm.towns.domain.claiming.OutpostSlots;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;

/** All menus and commands preview the same immutable selection, then confirm that precise plan. */
public final class LandService {
  private final TownService towns;
  private final Settling settling;
  private final Claiming claiming;
  private final ClaimPlanner planner;

  LandService(TownService towns, Claiming claiming) {
    this.towns = towns;
    this.settling = towns.settling();
    this.claiming = claiming;
    planner = new ClaimPlanner(claiming);
  }

  public ExpansionPolicy policy() {
    return claiming.policy().expansion();
  }

  /** A portal destination in this chunk would invalidate the in-flight Nether claim. */
  public boolean portalReserved(ChunkPos chunk) {
    return policy().nether().equals(chunk.world()) && settling.expansionTouches(chunk);
  }

  public Optional<ClaimPlan.Neighbor> neighbor(UUID player, ChunkPos chunk) {
    var state = settling.state();
    return ClaimSpacing.nearest(
        claiming.policy(),
        state,
        state.townIdOf(player).orElse(player),
        new ClaimSpacing.Area(chunk));
  }

  public Result<ClaimPlan, List<ClaimProblem>> preview(UUID player, ChunkPos center, int radius) {
    return preview(player, center, radius, Optional.empty());
  }

  public Result<ClaimPlan, List<ClaimProblem>> outpost(UUID player, ChunkPos center) {
    var state = settling.state();
    var town = state.townOf(player);
    if (town.isEmpty()) return Result.err(List.of(new ClaimProblem.NotInTown()));
    var id = town.orElseThrow().id();
    var core = state.core(id);
    if (core.isEmpty() || !state.manages(player, id))
      return Result.err(List.of(new ClaimProblem.OutpostOnly()));
    var next =
        OutpostSlots.next(
            state.claimsOf(id).stream().map(Claim::chunk).toList(),
            core.orElseThrow(),
            center.world(),
            new OutpostSlots.Prices(
                state.land().paid(id, center.world()), policy().outpostPrices()));
    if (next.isEmpty()) return Result.err(List.of(new ClaimProblem.NoSlot()));
    return preview(player, center, 0, next);
  }

  public Result<java.util.concurrent.CompletableFuture<Boolean>, List<ClaimProblem>> purchase(
      UUID player, ClaimPlan shown, OutpostStore store) {
    return outpost(player, shown.center())
        .flatMap(fresh -> {
          if (!fresh.equals(shown)) return Result.err(List.of(new ClaimProblem.ChangedPreview()));
          var town = towns.withLiveLevel(settling.state().town(shown.town()).orElseThrow());
          var payment = store.purchase(shown, town, settling.clocks().time().instant());
          var busy = Settling.Busy.expanding(town, java.util.Set.of(shown.center()));
          var change =
              settling.persistResult(
                  shown,
                  payment,
                  busy,
                  bought -> {
                    if (bought) {
                      var slot = shown.outpost().orElseThrow();
                      if (slot.price() > 0) {
                        settling
                            .state()
                            .land()
                            .purchased(town.id(), shown.center().world(), slot.number());
                      }
                      publish(town, shown);
                      settling
                          .events()
                          .leadershipChanged(town.id(), player, TownEvents.Decision.OUTPOST);
                    }
                  });
          return Result.ok(change.saved().thenCompose(ignored -> payment));
        });
  }

  private Result<ClaimPlan, List<ClaimProblem>> preview(
      UUID player, ChunkPos center, int radius, Optional<ClaimPlan.Slot> outpost) {
    if (settling.expanding() || settling.isPlayerBusy(player))
      return Result.err(List.of(new ClaimProblem.Busy()));
    var state = settling.state();
    return Claiming.attempt(player, state.townOf(player).map(towns::withLiveLevel), center, state)
        .flatMap(attempt -> planner.preview(attempt, radius, outpost))
        .flatMap(plan ->
            plan.additions().stream().anyMatch(claim -> settling.isChunkBusy(claim.chunk()))
                ? Result.err(List.of(new ClaimProblem.Busy()))
                : Result.ok(plan));
  }

  public Result<Change<ClaimPlan>, List<ClaimProblem>> apply(UUID player, ClaimPlan shown) {
    return preview(player, shown.center(), shown.radius())
        .flatMap(fresh -> {
          if (!shown.equals(fresh)) return Result.err(List.of(new ClaimProblem.ChangedPreview()));
          Town town = towns.withLiveLevel(settling.state().town(shown.town()).orElseThrow());
          var write = settling.store().addClaims(shown, settling.clocks().time().instant(), town);
          var chunks =
              shown.additions().stream().map(Claim::chunk).collect(Collectors.toUnmodifiableSet());
          return Result.ok(
              settling.persist(
                  shown, write, Settling.Busy.expanding(town, chunks), () -> publish(town, shown)));
        });
  }

  private void publish(Town town, ClaimPlan plan) {
    if (!town.isCamp()) settling.state().land().anchor(town.id(), plan.center());
    plan.additions().forEach(settling.state()::addClaim);
    settling.state().replaceTown(town);
    towns.afterGrowth(town.id());
  }
}
