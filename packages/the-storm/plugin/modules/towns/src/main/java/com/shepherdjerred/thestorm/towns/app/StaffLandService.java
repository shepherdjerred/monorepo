package com.shepherdjerred.thestorm.towns.app;

import static java.util.stream.Collectors.toUnmodifiableSet;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAttempt;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlan;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimPlanner;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimRemoval;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Reviews and persists an exact land edit for a named holding. Main thread only. */
public final class StaffLandService {
  public enum Operation {
    CLAIM,
    UNCLAIM
  }

  public record Square(ChunkPos center, int radius) {}

  public record Selection(Operation operation, String holding, Square square, boolean override) {}

  public sealed interface Edit {
    List<Claim> claims();

    record Add(ClaimPlan plan) implements Edit {
      @Override
      public List<Claim> claims() {
        return plan.additions();
      }
    }

    record Remove(List<Claim> claims) implements Edit {
      public Remove {
        claims = List.copyOf(claims);
      }
    }
  }

  public record Preview(Selection selection, UUID town, String name, Edit edit) {
    public int count() {
      return edit.claims().size();
    }
  }

  private final TownService towns;
  private final Settling settling;
  private final ClaimPlanner planner;

  StaffLandService(TownService towns, Claiming claiming) {
    this.towns = towns;
    settling = towns.settling();
    planner = new ClaimPlanner(claiming);
  }

  public Result<Preview, List<ClaimProblem>> preview(Selection selection) {
    int maxRadius = towns.land().policy().maxRadius();
    if (selection.square().radius() < 0 || selection.square().radius() > maxRadius) {
      return Result.err(List.of(new ClaimProblem.InvalidRadius(maxRadius)));
    }
    var state = settling.state();
    var found = state.named(selection.holding()).filter(town -> !town.historicalCustody());
    if (found.isEmpty()) {
      return Result.err(List.of(new ClaimProblem.NoOwnedHolding(selection.holding())));
    }
    var town = towns.withLiveLevel(found.orElseThrow());
    if (settling.isBusy(Settling.Busy.of(town, Set.of()))
        || (selection.operation() == Operation.CLAIM && settling.expanding())) {
      return Result.err(List.of(new ClaimProblem.Busy()));
    }
    var attempt = new ClaimAttempt(town.owner(), town, selection.square().center(), state);
    return edit(selection, attempt)
        .flatMap(edit ->
            edit.claims().stream().anyMatch(claim -> settling.isChunkBusy(claim.chunk()))
                ? Result.err(List.of(new ClaimProblem.Busy()))
                : Result.ok(new Preview(selection, town.id(), town.name(), edit)));
  }

  private Result<Edit, List<ClaimProblem>> edit(Selection selection, ClaimAttempt attempt) {
    return switch (selection.operation()) {
      case CLAIM ->
          planner
              .staff(attempt, selection.square().radius(), selection.override())
              .map(Edit.Add::new);
      case UNCLAIM ->
          ClaimRemoval.preview(attempt, selection.square().radius(), selection.override())
              .map(Edit.Remove::new);
    };
  }

  public Result<Change<Preview>, List<ClaimProblem>> apply(Preview shown) {
    return preview(shown.selection())
        .flatMap(fresh -> {
          if (!shown.equals(fresh)) return Result.err(List.of(new ClaimProblem.ChangedPreview()));
          var town = towns.withLiveLevel(settling.state().town(fresh.town()).orElseThrow());
          var chunks =
              fresh.edit().claims().stream().map(Claim::chunk).collect(toUnmodifiableSet());
          return Result.ok(
              switch (fresh.edit()) {
                case Edit.Add(var plan) -> add(fresh, town, chunks, plan);
                case Edit.Remove(var claims) -> remove(fresh, town, chunks, claims);
              });
        });
  }

  private Change<Preview> add(Preview shown, Town town, Set<ChunkPos> chunks, ClaimPlan plan) {
    var write = settling.store().addClaims(plan, settling.clocks().time().instant(), town);
    return settling.persist(
        shown,
        write,
        Settling.Busy.expanding(town, chunks),
        () -> towns.land().publish(town, plan));
  }

  private Change<Preview> remove(
      Preview shown, Town town, Set<ChunkPos> chunks, List<Claim> claims) {
    var state = settling.state();
    return settling.persist(
        shown,
        settling.store().removeClaims(claims),
        Settling.Busy.of(town, chunks),
        () -> {
          claims.forEach(claim -> state.removeClaim(claim.chunk()));
          settling.events().landChanged(town.id());
        });
  }
}
