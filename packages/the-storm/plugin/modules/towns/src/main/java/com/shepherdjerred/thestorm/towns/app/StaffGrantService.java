package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.town.CampClock;
import com.shepherdjerred.thestorm.towns.domain.town.CampPolicy;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/** Extra land and time that staff give one town or camp. Main thread only. */
public final class StaffGrantService {
  private final Settling settling;
  private final CampPolicy policy;

  public StaffGrantService(Settling settling, CampPolicy policy) {
    this.settling = settling;
    this.policy = policy;
  }

  /** Sets how many chunks {@code name} may hold beyond its usual limit; 0 removes the bonus. */
  public Result<Change<Town>, List<TownProblem>> setBonus(String name, int chunks) {
    return find(name).flatMap(town -> save(town.withBonusChunks(chunks)));
  }

  /** Moves the time the camp called {@code name} lapses {@code days} days later. */
  public Result<Change<Town>, List<TownProblem>> extend(String name, int days) {
    return camp(name)
        .flatMap(camp -> {
          var now = settling.clocks().time().instant();
          var lapse = CampClock.lapsesAt(camp, policy);
          var from = lapse.isBefore(now) ? now : lapse;
          return save(camp.keptUntil(from.plus(Duration.ofDays(days))));
        });
  }

  /** The camp called {@code name}. */
  public Result<Town, List<TownProblem>> camp(String name) {
    return find(name)
        .flatMap(town ->
            town.isCamp()
                ? Result.ok(town)
                : Result.err(List.of(new TownProblem.NoSuchTown(name))));
  }

  /** When {@code camp} lapses if nobody visits it again. */
  public Instant lapsesAt(Town camp) {
    return CampClock.lapsesAt(camp, policy);
  }

  private Result<Town, List<TownProblem>> find(String name) {
    Optional<Town> town = settling.state().named(name);
    return town.<Result<Town, List<TownProblem>>>map(Result::ok)
        .orElseGet(() -> Result.err(List.of(new TownProblem.NoSuchTown(name))));
  }

  private Result<Change<Town>, List<TownProblem>> save(Town town) {
    var busy = Settling.Busy.of(town, Set.of());
    if (settling.isBusy(busy)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    settling.state().replaceTown(town);
    return Result.ok(settling.persist(town, settling.store().saveTown(town), busy));
  }
}
