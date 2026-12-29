package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAttempt;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Validates land grants. Only durable writes publish new access or send a receipt. */
public final class AccessService {
  private final Settling settling;
  private final TownsState state;
  private final LandGrants grants;

  public record Trust(PlayerRef target, boolean on, Optional<Duration> duration) {}

  public record Request(
      boolean emergency, boolean remove, Optional<Duration> duration, String reason) {}

  private record Pending(Optional<Claim> claim, Settling.Busy busy) {}

  public enum Problem {
    LEADER,
    MAYOR,
    TARGET,
    REASON,
    STALE,
    BUSY
  }

  public AccessService(Settling settling) {
    this.settling = settling;
    state = settling.state();
    grants = state.land().grants();
  }

  Change<GuestPass> visitor(UUID actor, Town town, GuestPass pass, boolean remove) {
    var key =
        new LandReceipt.Key(town.id(), pass.guest(), LandReceipt.Kind.VISITOR, Optional.empty());
    var receipt =
        grants.next(
            settling.clocks(),
            actor,
            key,
            new LandReceipt.Terms(
                remove ? Optional.empty() : Optional.of(pass.expiresAt()), remove, ""));
    return save(
        receipt,
        pass,
        new Pending(Optional.empty(), Settling.Busy.of(town, Set.of())),
        () -> {
          if (!remove) state.guests().putGuestPass(pass);
        });
  }

  Result<Change<Claim>, List<ClaimProblem>> trust(
      Claiming claiming, ClaimAttempt attempt, Trust trust) {
    var target = trust.target();
    boolean on = trust.on();
    var resident = state.claimAt(attempt.chunk()).flatMap(Claim::resident);
    var scope = resident.isPresent() ? LandReceipt.Kind.HOME : LandReceipt.Kind.TRUST;
    var key =
        new LandReceipt.Key(attempt.town().id(), target.id(), scope, Optional.of(attempt.chunk()));
    var now = settling.clocks().time().instant();
    var until = trust.duration().map(now::plus);
    boolean renew =
        grants
            .get(key)
            .filter(old ->
                !old.active(now)
                    || old.expires()
                        .filter(expires -> until.filter(expires::isBefore).isPresent())
                        .isPresent())
            .isPresent();
    return claiming
        .trust(attempt, target, on, renew)
        .map(claim -> {
          var receipt =
              grants.next(
                  settling.clocks(), attempt.player(), key, new LandReceipt.Terms(until, !on, ""));
          if (!on) state.replaceClaim(claim);
          return save(
              receipt,
              claim,
              new Pending(Optional.of(claim), Settling.Busy.of(claim)),
              () -> {
                if (on) state.replaceClaim(claim);
                settling.events().landChanged(claim.townId());
              });
        });
  }

  /** Shared builders can edit existing blocks. An emergency suspension never changes a lock. */
  public Result<LandReceipt, Problem> preview(UUID actor, UUID target, Request request) {
    boolean emergency = request.emergency();
    boolean remove = request.remove();
    var reason = request.reason();
    var own = state.townOf(actor);
    if (own.isEmpty() || !state.manages(actor, own.orElseThrow().id()))
      return Result.err(Problem.LEADER);
    var town = own.orElseThrow();
    if (emergency && !town.owner().equals(actor)) return Result.err(Problem.MAYOR);
    if (emergency && (reason.isBlank() || reason.length() > 160)) return Result.err(Problem.REASON);
    var scope = emergency ? LandReceipt.Kind.EMERGENCY : LandReceipt.Kind.BUILDER;
    if (!remove && town.members().containsKey(target)) return Result.err(Problem.TARGET);
    var key = new LandReceipt.Key(town.id(), target, scope, Optional.empty());
    var now = settling.clocks().time().instant();
    if (grants.get(key).filter(entry -> entry.active(now)).isPresent() != remove)
      return Result.err(Problem.TARGET);
    return Result.ok(
        grants.next(
            settling.clocks(),
            actor,
            key,
            new LandReceipt.Terms(request.duration().map(now::plus), remove, reason)));
  }

  public Result<Change<LandReceipt>, Problem> confirm(UUID actor, LandReceipt shown) {
    var now = settling.clocks().time().instant();
    var town = state.townOf(actor);
    boolean emergency = shown.scope() == LandReceipt.Kind.EMERGENCY;
    if (!shown.actor().equals(actor)
        || town.isEmpty()
        || !town.orElseThrow().id().equals(shown.town())
        || (!emergency && shown.scope() != LandReceipt.Kind.BUILDER)
        || !now.isBefore(shown.at().plusSeconds(30))
        || !grants.get(shown.key()).map(LandReceipt::operation).equals(shown.previous()))
      return Result.err(Problem.STALE);
    var recheck =
        preview(
            actor,
            shown.target(),
            new Request(emergency, shown.revoked(), Optional.empty(), shown.reason()));
    if (!recheck.isOk()) return Result.err(Problem.STALE);
    var busy = Settling.Busy.of(town.orElseThrow(), Set.of());
    if (settling.isBusy(busy)) return Result.err(Problem.BUSY);
    if (emergency != shown.revoked()) grants.put(shown);
    return Result.ok(save(shown, shown, new Pending(Optional.empty(), busy), () -> {}));
  }

  private <T> Change<T> save(LandReceipt receipt, T result, Pending pending, Runnable publish) {
    var write = settling.store().saveAccess(receipt, pending.claim());
    return settling.persist(
        result,
        write,
        pending.busy(),
        () -> {
          grants.put(receipt);
          publish.run();
          settling.events().landAccessChanged(receipt);
        });
  }
}
