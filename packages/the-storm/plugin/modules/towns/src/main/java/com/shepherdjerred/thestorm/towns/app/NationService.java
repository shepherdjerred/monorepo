package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Action;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Diplomacy;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Proposal;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownNames;
import java.util.HashSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Membership changes require the acting town's mayor and a fresh review of the entire group. */
public final class NationService {
  private final TownService towns;
  private final Settling settling;
  private final TownsState state;
  private final NationBook book;
  private boolean writing;

  public NationService(TownService towns) {
    this.towns = towns;
    settling = towns.settling();
    state = settling.state();
    book = state.land().nations();
  }

  public enum Problem {
    MAYOR,
    GOVERNOR,
    NAME,
    OCCUPIED,
    NOT_INVITED,
    NO_NATION,
    NOT_LEAD,
    TARGET,
    TRANSFER_FIRST,
    NOT_OFFERED,
    STALE,
    BUSY
  }

  public Result<Diplomacy, Problem> preview(UUID player, Action action, String argument) {
    return review(player, action, argument, Optional.empty());
  }

  private Result<Diplomacy, Problem> review(
      UUID player, Action action, String argument, Optional<UUID> existingId) {
    var own = state.townOf(player).filter(t -> !t.isCamp() && t.owner().equals(player));
    if (own.isEmpty()) return Result.err(Problem.MAYOR);
    var town = own.orElseThrow();
    var id = town.id();
    var membership = book.of(id);
    var proposal = new Proposal(id, player, action, argument);
    if (action == Action.CREATE || action == Action.JOIN) {
      if (membership.isPresent()) return Result.err(Problem.OCCUPIED);
      if (action == Action.CREATE) return found(town, proposal, existingId);
      var invitation = book.named(argument).filter(n -> n.invited().contains(id));
      if (invitation.isEmpty()) return Result.err(Problem.NOT_INVITED);
      return Result.ok(new Diplomacy(proposal, invitation, invitation.map(n -> n.join(id))));
    }
    if (membership.isEmpty()) return Result.err(Problem.NO_NATION);
    var nation = membership.orElseThrow();
    return modify(nation, id, action, argument)
        .map(after -> new Diplomacy(proposal, membership, after));
  }

  private Result<Diplomacy, Problem> found(
      Town town, Proposal proposal, Optional<UUID> existingId) {
    var argument = proposal.argument();
    var id = town.id();
    if (towns.withLiveLevel(town).governorLevel() < 3) return Result.err(Problem.GOVERNOR);
    if (!TownNames.isPublic(argument) || book.named(argument).isPresent())
      return Result.err(Problem.NAME);
    var random = settling.clocks().random();
    var key = existingId.orElseGet(() -> new UUID(random.nextLong(), random.nextLong()));
    return Result.ok(
        new Diplomacy(proposal, Optional.empty(), Optional.of(Nation.found(key, argument, id))));
  }

  private Result<Optional<Nation>, Problem> modify(
      Nation nation, UUID id, Action action, String argument) {
    boolean leads = nation.lead().equals(id);
    if (action == Action.LEAVE) {
      if (leads) return Result.err(Problem.TRANSFER_FIRST);
      return Result.ok(Optional.of(nation.without(id)));
    }
    if (action == Action.ACCEPT) {
      if (!nation.successor().equals(Optional.of(id))) return Result.err(Problem.NOT_OFFERED);
      return Result.ok(Optional.of(nation.transfer()));
    }
    if (!leads) return Result.err(Problem.NOT_LEAD);
    if (action == Action.DISSOLVE) return Result.ok(Optional.empty());
    return manageTarget(nation, id, action, argument);
  }

  private Result<Optional<Nation>, Problem> manageTarget(
      Nation nation, UUID id, Action action, String argument) {
    var other =
        state
            .named(argument)
            .filter(t -> !t.isCamp() && !t.historicalCustody() && !t.id().equals(id))
            .map(Town::id);
    if (other.isEmpty()) return Result.err(Problem.TARGET);
    var target = other.orElseThrow();
    return switch (action) {
      case INVITE ->
          book.of(target).isEmpty() && !nation.invited().contains(target)
              ? Result.ok(Optional.of(nation.invite(target)))
              : Result.err(Problem.TARGET);
      case REMOVE ->
          nation.towns().contains(target) || nation.invited().contains(target)
              ? Result.ok(Optional.of(nation.without(target)))
              : Result.err(Problem.TARGET);
      case TRANSFER ->
          nation.towns().contains(target)
              ? Result.ok(Optional.of(nation.offerTo(target)))
              : Result.err(Problem.TARGET);
      case CREATE, JOIN, LEAVE, ACCEPT, DISSOLVE ->
          throw new IllegalStateException("Unexpected action " + action);
    };
  }

  public Result<Change<Diplomacy>, Problem> confirm(UUID player, Diplomacy shown) {
    if (writing) return Result.err(Problem.BUSY);
    var fresh =
        review(player, shown.action(), shown.argument(), Optional.of(shown.affected().id()));
    if (!fresh.equals(Result.ok(shown))) return Result.err(Problem.STALE);
    var affected = new HashSet<UUID>();
    shown
        .before()
        .ifPresent(n -> {
          affected.addAll(n.towns());
          affected.addAll(n.invited());
        });
    shown
        .after()
        .ifPresent(n -> {
          affected.addAll(n.towns());
          affected.addAll(n.invited());
        });
    var players = new HashSet<UUID>();
    for (var id : affected) {
      var town = state.town(id).orElseThrow();
      if (settling.isPlayerBusy(town.owner())) return Result.err(Problem.BUSY);
      players.addAll(town.members().keySet());
    }
    var busy = new Settling.Busy(shown.town(), players, Set.of());
    if (settling.isBusy(busy)) return Result.err(Problem.BUSY);
    var write = settling.store().editLand(shown);
    writing = true;
    var change = settling.persist(shown, write, busy, () -> publish(shown));
    var _ = change.saved().whenComplete((_, _) -> writing = false);
    return Result.ok(change);
  }

  private void publish(Diplomacy edit) {
    state.land().apply(edit);
    book.refresh(state);
    if (edit.action() == Action.JOIN) {
      for (var other : edit.affected().towns()) {
        if (!other.equals(edit.town())) state.guests().removeAlliance(edit.town(), other);
      }
    }
    settling.events().nationChanged(edit);
  }
}
