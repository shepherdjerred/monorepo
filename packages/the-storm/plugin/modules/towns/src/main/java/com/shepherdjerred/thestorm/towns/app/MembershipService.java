package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimLimits;
import com.shepherdjerred.thestorm.towns.domain.town.Invitations;
import com.shepherdjerred.thestorm.towns.domain.town.Membership;
import com.shepherdjerred.thestorm.towns.domain.town.MembershipPolicy;
import com.shepherdjerred.thestorm.towns.domain.town.PendingTransfers;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * Joining, leaving and running a town: invitations, kicks, ranks, handovers and renames. Changes
 * become visible in memory once saved through {@link Settling}; invitations and pending handovers
 * live in memory only. Main thread only.
 */
public final class MembershipService {

  private final Settling settling;
  private final Invitations invitations;
  private final PendingTransfers transfers;
  private final Hooks hooks;
  private final int campMembers;
  private final java.util.Map<String, UUID> inviters = new java.util.HashMap<>();

  private static String inviteKey(UUID town, UUID invitee) {
    return town + ":" + invitee;
  }

  /**
   * What membership needs from outside the town itself.
   *
   * @param levels players' live Governor levels
   * @param limits how much land a town may hold at an owner's level
   * @param departures told once a player's leaving or kick is saved
   */
  public record Hooks(
      OwnerLevels levels,
      ClaimLimits limits,
      Departures departures,
      BooleanSupplier locksSettling,
      Joins joins,
      java.util.function.BiConsumer<String, UUID> invites) {
    public Hooks(OwnerLevels levels, ClaimLimits limits, Departures departures) {
      this(levels, limits, departures, () -> false);
    }

    public Hooks(
        OwnerLevels levels,
        ClaimLimits limits,
        Departures departures,
        BooleanSupplier locksSettling) {
      this(levels, limits, departures, locksSettling, Joins.NONE, (town, player) -> {});
    }
  }

  /** Told once a player's join is saved. */
  @FunctionalInterface
  public interface Joins {

    Joins NONE = (town, player, inviter) -> {};

    void joined(String town, UUID player, java.util.Optional<UUID> inviter);
  }

  /** Told when a player has left a town, or been kicked from it, and that is saved. */
  @FunctionalInterface
  public interface Departures {

    /** Nobody listens. */
    Departures NONE = (townId, player, lockIds) -> {};

    void left(UUID townId, UUID player, Set<UUID> lockIds);
  }

  public MembershipService(Settling settling, MembershipPolicy policy, Hooks hooks) {
    this(settling, policy, hooks, Integer.MAX_VALUE);
  }

  public MembershipService(
      Settling settling, MembershipPolicy policy, Hooks hooks, int campMembers) {
    this.settling = settling;
    this.invitations = new Invitations(policy.inviteExpiry());
    this.transfers = new PendingTransfers(policy.transferWindow());
    this.hooks = hooks;
    this.campMembers = campMembers;
  }

  /** Invites {@code invitee} to {@code inviter}'s town; returns that town. */
  public Result<Town, List<TownProblem>> invite(UUID inviter, PlayerRef invitee) {
    if (settling.isPlayerBusy(inviter) || settling.isPlayerBusy(invitee.id())) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    return Membership.invite(inviter, invitee, state(), campMembers)
        .map(town -> {
          var at = now();
          var existing = invitations.isInvited(town.id(), invitee.id(), at);
          invitations.invite(town.id(), invitee.id(), at);
          inviters.put(inviteKey(town.id(), invitee.id()), inviter);
          if (!town.isCamp() && !existing) hooks.invites().accept(town.name(), invitee.id());
          return town;
        });
  }

  /** {@code player} joins the town named {@code townName}, which invited them. */
  public Result<Change<Town>, List<TownProblem>> accept(UUID player, String townName) {
    return named(townName)
        .flatMap(town -> notBusy(town, player))
        .flatMap(town ->
            Membership.join(
                player,
                town,
                state(),
                new Membership.JoinTerms(
                    invitations.isInvited(town.id(), player, now()), campMembers)))
        .map(town -> {
          var inviter = java.util.Optional.ofNullable(inviters.get(inviteKey(town.id(), player)));
          return save(
              town,
              player,
              () -> {
                invitations.forgetInvitee(player);
                inviters.keySet().removeIf(key -> key.endsWith(":" + player));
                hooks.joins().joined(town.name(), player, inviter);
              });
        });
  }

  /** {@code player} turns down the town named {@code townName}; returns that town. */
  public Result<Town, List<TownProblem>> deny(UUID player, String townName) {
    return named(townName)
        .flatMap(town -> notBusy(town, player))
        .flatMap(town -> {
          var withdrawn = invitations.withdraw(town.id(), player, now());
          inviters.remove(inviteKey(town.id(), player));
          return withdrawn
              ? Result.ok(town)
              : Result.err(List.of(new TownProblem.NotInvited(town.name())));
        });
  }

  /** The towns whose invitations {@code player} may still accept. */
  public List<Town> invitationsFor(UUID player) {
    return invitations.openFor(player, now()).stream()
        .flatMap(id -> state().town(id).stream())
        .toList();
  }

  /** {@code player} leaves; once saved, their locks in the town's claims pass to its owner. */
  public Result<Change<Town>, List<TownProblem>> leave(UUID player) {
    return departing(player, player, () -> Membership.leave(player, state()));
  }

  /** {@code target} is kicked; once saved, their locks in the town's claims pass to its owner. */
  public Result<Change<Town>, List<TownProblem>> kick(UUID actor, PlayerRef target) {
    return departing(actor, target.id(), () -> Membership.kick(actor, target, state()));
  }

  private Result<Change<Town>, List<TownProblem>> departing(
      UUID actor, UUID departed, Supplier<Result<Town, List<TownProblem>>> rule) {
    if (hooks.locksSettling().getAsBoolean()
        || settling.isPlayerBusy(actor)
        || settling.isPlayerBusy(departed)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    return rule.get().map(town -> saveDeparture(town, departed));
  }

  public Result<Change<Town>, List<TownProblem>> promote(UUID actor, PlayerRef target) {
    return unlessBusy(
        actor, target.id(), () -> Membership.promote(actor, target, state()), town -> {});
  }

  public Result<Change<Town>, List<TownProblem>> demote(UUID actor, PlayerRef target) {
    return unlessBusy(
        actor, target.id(), () -> Membership.demote(actor, target, state()), town -> {});
  }

  /**
   * Records that {@code actor} wants to hand their town to {@code target}; they confirm with {@link
   * #confirmTransfer} within the configured window.
   */
  public Result<Town, List<TownProblem>> requestTransfer(UUID actor, PlayerRef target) {
    if (settling.isPlayerBusy(actor) || settling.isPlayerBusy(target.id())) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    return Membership.transferable(actor, target, state())
        .map(town -> {
          transfers.request(town.id(), target, now());
          return town;
        });
  }

  /**
   * Hands {@code actor}'s town to the player they named in {@link #requestTransfer}. The new owner
   * must be online, hold Governor I or better, and be able to hold the town's land at their level.
   * A refused confirmation keeps the request, so it can be retried until it expires.
   */
  public Result<Change<Town>, List<TownProblem>> confirmTransfer(UUID actor) {
    var town = state().townOf(actor);
    var target = town.flatMap(found -> transfers.pending(found.id(), now()));
    if (town.isEmpty() || target.isEmpty()) {
      return Result.err(List.of(new TownProblem.NoPendingTransfer()));
    }
    var live = hooks.levels().liveLevel(target.get().id());
    var level = live.isPresent() ? live.getAsInt() : 0;
    var successor =
        new Membership.Successor(
            live.isPresent(),
            level,
            hooks.limits().maxClaims(town.get().withGovernorLevel(level)),
            state().claimCount(town.get().id()));
    return unlessBusy(
        actor,
        target.get().id(),
        () -> Membership.transfer(actor, target.get(), successor, state()),
        done -> transfers.done(done.id()));
  }

  /**
   * Checks, without saving, that staff may make {@code target} the mayor of the historical town
   * named {@code townName}; returns that town as it is now. {@link #assignHistoricalMayor} checks
   * again when staff confirm.
   */
  public Result<Town, List<TownProblem>> checkHistoricalMayor(String townName, PlayerRef target) {
    return named(townName)
        .flatMap(town ->
            Membership.assignHistorical(town, target, levelOf(target.id()), state())
                .map(assigned -> town));
  }

  /**
   * Staff make {@code target} the mayor and only member of the town named {@code townName}, which
   * must be held in historical custody. The target joins at their live Governor level, or 0 while
   * offline; their level is recorded again when they are next seen. The web map is redrawn once
   * saved.
   */
  public Result<Change<Town>, List<TownProblem>> assignHistoricalMayor(
      String townName, PlayerRef target) {
    if (settling.isPlayerBusy(target.id())) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    return named(townName)
        .flatMap(town -> notBusy(town, target.id()))
        .flatMap(town -> Membership.assignHistorical(town, target, levelOf(target.id()), state()))
        .map(town -> save(town, target.id(), () -> settling.events().landChanged(town.id())));
  }

  private int levelOf(UUID player) {
    var live = hooks.levels().liveLevel(player);
    return live.isPresent() ? live.getAsInt() : 0;
  }

  /** How long an owner has to confirm a handover. */
  public Duration transferWindow() {
    return transfers.window();
  }

  /** Renames {@code actor}'s town; the web map is redrawn once saved. */
  public Result<Change<Town>, List<TownProblem>> rename(UUID actor, String name) {
    if (state().heritageNameReserved(name, state().townOf(actor).map(Town::id))) {
      return Result.err(List.of(new TownProblem.NameTaken(name)));
    }
    return unlessBusy(
        actor,
        actor,
        () -> Membership.rename(actor, name, state()),
        town -> settling.events().landChanged(town.id()));
  }

  /** Forgets every invitation and handover of {@code townId}, for when the town is deleted. */
  public void forgetTown(UUID townId) {
    invitations.forgetTown(townId);
    transfers.done(townId);
  }

  /** Something to do with a town once a change to it is saved. */
  @FunctionalInterface
  private interface TownAction {
    void run(Town town);
  }

  /**
   * Checks {@code rule} and saves the town it returns, unless {@code actor}, {@code touched} or
   * their towns are being saved: a change is never checked against a state that may be undone.
   */
  private Result<Change<Town>, List<TownProblem>> unlessBusy(
      UUID actor,
      UUID touched,
      Supplier<Result<Town, List<TownProblem>>> rule,
      TownAction afterSave) {
    if (settling.isPlayerBusy(actor) || settling.isPlayerBusy(touched)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    return rule.get().map(town -> save(town, touched, () -> afterSave.run(town)));
  }

  private Result<Town, List<TownProblem>> notBusy(Town town, UUID touched) {
    var current = state().town(town.id()).orElseThrow();
    var players = new HashSet<>(current.members().keySet());
    players.add(touched);
    return settling.isBusy(new Settling.Busy(town.id(), players, Set.of()))
        ? Result.err(List.of(new TownProblem.Busy()))
        : Result.ok(town);
  }

  private Change<Town> save(Town updated, UUID touched, Runnable afterSave) {
    var before = state().town(updated.id()).orElseThrow();
    var players = new HashSet<>(before.members().keySet());
    players.addAll(updated.members().keySet());
    players.add(touched);
    return settling.persist(
        updated,
        settling.store().saveTown(updated),
        new Settling.Busy(updated.id(), players, Set.of()),
        () -> {
          state().replaceTown(updated);
          if (!before.owner().equals(updated.owner())
              || !before.members().keySet().equals(updated.members().keySet())) {
            settling.events().landChanged(updated.id());
          }
          afterSave.run();
        });
  }

  private Change<Town> saveDeparture(Town updated, UUID departed) {
    var players = new HashSet<>(state().town(updated.id()).orElseThrow().members().keySet());
    players.addAll(updated.members().keySet());
    players.add(departed);
    var write = settling.store().saveDeparture(updated, departed);
    // A departing player loses protection access immediately, including explicit claim trust.
    // Settling reloads the stored state if the write fails.
    state().replaceTown(updated);
    state().removeClaimTrust(updated.id(), departed);
    state().releasePersonalChunks(updated.id(), departed);
    settling.events().landChanged(updated.id());
    return settling.persistResult(
        updated,
        write,
        new Settling.Busy(updated.id(), players, Set.of()),
        ids -> hooks.departures().left(updated.id(), departed, ids));
  }

  private Result<Town, List<TownProblem>> named(String townName) {
    return state()
        .named(townName)
        .<Result<Town, List<TownProblem>>>map(Result::ok)
        .orElseGet(() -> Result.err(List.of(new TownProblem.NoSuchTown(townName))));
  }

  private TownsState state() {
    return settling.state();
  }

  private Instant now() {
    return settling.clocks().time().instant();
  }
}
