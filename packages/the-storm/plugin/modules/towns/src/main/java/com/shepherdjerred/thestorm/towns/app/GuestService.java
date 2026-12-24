package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Guest building passes and town alliances: who may build as a guest on a town's shared land. Each
 * change appears only once it is saved, since it widens what someone may do.
 */
public final class GuestService {

  private final Settling settling;

  GuestService(Settling settling) {
    this.settling = settling;
  }

  /**
   * Gives {@code target} a guest building pass in {@code actor}'s town for {@code length}. The pass
   * appears only once it is saved, since it expands what someone may do.
   */
  public Result<Change<GuestPass>, List<TownProblem>> grantGuest(
      UUID actor, PlayerRef target, Duration length) {
    var town = state().townOf(actor);
    if (town.isEmpty()) {
      return Result.err(List.of(new TownProblem.NotInTown()));
    }
    var held = town.orElseThrow();
    var role = held.roleOf(actor).orElseThrow();
    if (!role.manages()) {
      return Result.err(List.of(new TownProblem.CannotManageGuests(role)));
    }
    if (held.roleOf(target.id()).isPresent()
        || state().guests().isGuest(target.id(), held.id(), now())) {
      return Result.err(List.of(new TownProblem.AlreadyGuest(target.name())));
    }
    if (settling.isPlayerBusy(actor)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    var pass = new GuestPass(held.id(), target.id(), actor, now().plus(length));
    return Result.ok(
        settling.persist(
            pass,
            settling.store().saveGuestPass(pass),
            Settling.Busy.of(held, Set.of()),
            () -> state().guests().putGuestPass(pass)));
  }

  /** Takes {@code target}'s guest pass in {@code actor}'s town back, at once. */
  public Result<Change<GuestPass>, List<TownProblem>> revokeGuest(UUID actor, PlayerRef target) {
    var town = state().townOf(actor);
    if (town.isEmpty()) {
      return Result.err(List.of(new TownProblem.NotInTown()));
    }
    var held = town.orElseThrow();
    var role = held.roleOf(actor).orElseThrow();
    if (!role.manages()) {
      return Result.err(List.of(new TownProblem.CannotManageGuests(role)));
    }
    var existing = state().guests().guestPass(target.id(), held.id());
    if (existing.isEmpty()) {
      return Result.err(List.of(new TownProblem.NotGuest(target.name())));
    }
    if (settling.isPlayerBusy(actor)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    state().guests().removeGuestPass(held.id(), target.id());
    return Result.ok(
        settling.persist(
            existing.orElseThrow(),
            settling.store().deleteGuestPass(held.id(), target.id()),
            Settling.Busy.of(held, Set.of())));
  }

  /**
   * Asks the town named {@code otherName} to ally with {@code actor}'s town, or accepts their
   * waiting request when there is one. Owners only: an alliance hands a whole town guest rights.
   */
  public Result<Change<TownAlliance>, List<TownProblem>> requestAlliance(
      UUID actor, String otherName) {
    var mine = state().townOf(actor);
    var other = state().named(otherName);
    if (mine.isEmpty()) {
      return Result.err(List.of(new TownProblem.NotInTown()));
    }
    if (other.isEmpty()) {
      return Result.err(List.of(new TownProblem.NoSuchTown(otherName)));
    }
    var held = mine.orElseThrow();
    var theirs = other.orElseThrow();
    var problem = allianceProblem(actor, held, theirs);
    if (problem != null) {
      return Result.err(List.of(problem));
    }
    var existing = state().guests().allianceBetween(held.id(), theirs.id());
    if (existing.isPresent()) {
      var current = existing.orElseThrow();
      if (current.status() == TownAlliance.Status.ACTIVE) {
        return Result.err(List.of(new TownProblem.AlreadyAllied(theirs.name())));
      }
      if (current.requestedByTown().equals(held.id())) {
        return Result.err(List.of(new TownProblem.AlliancePending(theirs.name())));
      }
      // They asked us first: this request is the acceptance.
      var accepted = current.accepted();
      return Result.ok(persistAlliance(accepted, held, theirs));
    }
    var alliance =
        TownAlliance.between(held.id(), theirs.id(), held.id(), TownAlliance.Status.PENDING);
    return Result.ok(persistAlliance(alliance, held, theirs));
  }

  /** Accepts a waiting alliance request from the town named {@code otherName}. Owners only. */
  public Result<Change<TownAlliance>, List<TownProblem>> acceptAlliance(
      UUID actor, String otherName) {
    var mine = state().townOf(actor);
    var other = state().named(otherName);
    if (mine.isEmpty()) {
      return Result.err(List.of(new TownProblem.NotInTown()));
    }
    if (other.isEmpty()) {
      return Result.err(List.of(new TownProblem.NoSuchTown(otherName)));
    }
    var held = mine.orElseThrow();
    var theirs = other.orElseThrow();
    var problem = allianceProblem(actor, held, theirs);
    if (problem != null) {
      return Result.err(List.of(problem));
    }
    var existing = state().guests().allianceBetween(held.id(), theirs.id());
    if (existing.isEmpty()) {
      return Result.err(List.of(new TownProblem.NoAlliance(theirs.name())));
    }
    var current = existing.orElseThrow();
    if (current.status() == TownAlliance.Status.ACTIVE) {
      return Result.err(List.of(new TownProblem.AlreadyAllied(theirs.name())));
    }
    if (current.requestedByTown().equals(held.id())) {
      return Result.err(List.of(new TownProblem.AlliancePending(theirs.name())));
    }
    return Result.ok(persistAlliance(current.accepted(), held, theirs));
  }

  /** Ends the alliance or request between {@code actor}'s town and {@code otherName}, at once. */
  public Result<Change<TownAlliance>, List<TownProblem>> endAlliance(UUID actor, String otherName) {
    var mine = state().townOf(actor);
    var other = state().named(otherName);
    if (mine.isEmpty()) {
      return Result.err(List.of(new TownProblem.NotInTown()));
    }
    if (other.isEmpty()) {
      return Result.err(List.of(new TownProblem.NoSuchTown(otherName)));
    }
    var held = mine.orElseThrow();
    var theirs = other.orElseThrow();
    var problem = allianceProblem(actor, held, theirs);
    if (problem != null) {
      return Result.err(List.of(problem));
    }
    var existing = state().guests().allianceBetween(held.id(), theirs.id());
    if (existing.isEmpty()) {
      return Result.err(List.of(new TownProblem.NoAlliance(theirs.name())));
    }
    var current = existing.orElseThrow();
    state().guests().removeAlliance(held.id(), theirs.id());
    return Result.ok(
        settling.persist(
            current,
            settling.store().deleteAlliance(current.firstTown(), current.secondTown()),
            bothTowns(held, theirs)));
  }

  /** Turns down a pending request {@code otherName} made to {@code actor}'s town. */
  public Result<Change<TownAlliance>, List<TownProblem>> declineAlliance(
      UUID actor, String otherName) {
    var mine = state().townOf(actor);
    var other = state().named(otherName);
    if (mine.isPresent() && other.isPresent()) {
      var pending =
          state()
              .guests()
              .allianceBetween(mine.orElseThrow().id(), other.orElseThrow().id())
              .filter(alliance -> alliance.status() == TownAlliance.Status.PENDING)
              .filter(alliance -> alliance.requestedByTown().equals(other.orElseThrow().id()));
      if (pending.isEmpty()) {
        return Result.err(List.of(new TownProblem.NoAlliance(other.orElseThrow().name())));
      }
    }
    return endAlliance(actor, otherName);
  }

  private @org.jspecify.annotations.Nullable TownProblem allianceProblem(
      UUID actor, Town held, Town theirs) {
    if (held.id().equals(theirs.id())) {
      return new TownProblem.NotYourself();
    }
    var role = held.roleOf(actor).orElseThrow();
    if (role != TownRole.OWNER) {
      return new TownProblem.NotOwner(role);
    }
    if (settling.isPlayerBusy(actor)
        || settling.isBusy(bothTowns(held, theirs))
        || settling.isBusy(Settling.Busy.of(theirs, Set.of()))) {
      return new TownProblem.Busy();
    }
    return null;
  }

  /**
   * Keeps every member of both towns busy, so neither owner can change the pair while the other's
   * change is still being saved.
   */
  private static Settling.Busy bothTowns(Town held, Town theirs) {
    var players = new HashSet<>(held.members().keySet());
    players.addAll(theirs.members().keySet());
    return new Settling.Busy(held.id(), players, Set.of());
  }

  private Change<TownAlliance> persistAlliance(TownAlliance alliance, Town held, Town theirs) {
    return settling.persist(
        alliance,
        settling.store().saveAlliance(alliance),
        bothTowns(held, theirs),
        () -> state().guests().putAlliance(alliance));
  }

  private TownsState state() {
    return settling.state();
  }

  private Instant now() {
    return settling.clocks().time().instant();
  }
}
