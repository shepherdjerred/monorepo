package com.shepherdjerred.thestorm.towns.app;

import static java.util.stream.Collectors.toUnmodifiableSet;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.claiming.AutoClaim;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimAttempt;
import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.claiming.Claiming;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.town.Founding;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownNames;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import com.shepherdjerred.thestorm.towns.domain.town.TownRules;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Founding and deleting towns, and their land: claims, flags and claim trust. Each use case
 * validates against the in-memory state and saves it through {@link Settling}. Permission-reducing
 * changes apply at once; permission-expanding changes become visible only after storage commits.
 * Main thread only.
 *
 * <p>A claim is checked against the owner's live Governor level when they are online, and that
 * level is stored with the claim, so the town's limit holds while they are away.
 */
public final class TownService {

  private final Settling settling;
  private final Claiming claiming;
  private final OwnerLevels levels;
  private final TownMilestoneHub milestones = new TownMilestoneHub();
  private final GuestService guests;

  public TownService(Settling settling, Claiming claiming, OwnerLevels levels) {
    this.settling = settling;
    this.claiming = claiming;
    this.levels = levels;
    this.guests = new GuestService(settling);
  }

  /** Guest passes and alliances. */
  public GuestService guests() {
    return guests;
  }

  public Settling settling() {
    return settling;
  }

  /** Saved foundings and growth, for relays such as Discord. */
  public TownMilestones milestones() {
    return milestones;
  }

  /**
   * Founds a camp owned by {@code founder}, stored under {@code accountName}. A camp is not
   * announced.
   */
  public Result<Change<Town>, List<TownProblem>> foundCamp(UUID founder, String accountName) {
    if (settling.isPlayerBusy(founder)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    var existing = state().townOf(founder);
    if (existing.isPresent()) {
      return Result.err(
          List.of(
              existing.get().isCamp()
                  ? new TownProblem.AlreadyInCamp()
                  : new TownProblem.AlreadyInTown(existing.get().name())));
    }
    var name = TownNames.friendly(accountName, candidate -> state().named(candidate).isPresent());
    if (name.isEmpty()) {
      return Result.err(List.of(new TownProblem.InvalidName(accountName)));
    }
    var clocks = settling.clocks();
    var town =
        Town.camp(
            TownRules.newId(clocks.random()), name.orElseThrow(), clocks.time().instant(), founder);
    state().addTown(town);
    return Result.ok(
        settling.persist(
            town,
            settling.store().createTown(town),
            Settling.Busy.of(town, Set.of()),
            () -> milestones.publish(new TownMilestones.Milestone.CampFounded(founder))));
  }

  /** Turns {@code player}'s camp into a town named {@code name} at Governor {@code level}. */
  public Result<Change<Town>, List<TownProblem>> charter(UUID player, String name, int level) {
    if (settling.isPlayerBusy(player)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    if (state().heritageNameReserved(name, state().townOf(player).map(Town::id))) {
      return Result.err(List.of(new TownProblem.NameTaken(name)));
    }
    return TownRules.charter(player, name, level, state())
        .map(town ->
            settling.persist(
                town,
                settling.store().saveTown(town),
                Settling.Busy.of(town, Set.of()),
                () -> {
                  state().replaceTown(town);
                  settling.events().landChanged(town.id());
                  milestones.publish(new TownMilestones.Milestone.Founded(town.name(), player));
                  milestones.publish(new TownMilestones.Milestone.Chartered(player));
                }));
  }

  /** Deletes {@code player}'s camp once they repeat {@code delete}. */
  public Result<Change<Town>, List<TownProblem>> disbandCamp(
      UUID player, String confirmation, Map<UUID, String> notices) {
    if (settling.isPlayerBusy(player)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    return TownRules.disbandCamp(player, confirmation, state())
        .map(town ->
            settling.persist(
                town,
                settling.store().deleteCamp(town.id(), notices),
                Settling.Busy.of(town, Set.of()),
                () -> {
                  state().removeTown(town.id());
                  settling.events().removed(town.id());
                }));
  }

  /** Refreshes a camp's idle clock when {@code player}, one of its members, is on the server. */
  public void touchCamp(UUID player) {
    var town = state().townOf(player);
    if (town.isEmpty()
        || !town.get().isCamp()
        || settling.isBusy(Settling.Busy.of(town.get(), Set.of()))) {
      return;
    }
    var updated = town.get().seen(now());
    state().replaceTown(updated);
    var _ =
        settling.persist(
            updated, settling.store().saveTown(updated), Settling.Busy.of(updated, Set.of()));
  }

  /** Marks {@code camp} warned for this idle period. */
  public void warnCamp(Town camp) {
    if (!camp.isCamp()
        || camp.expiryWarned()
        || settling.isBusy(Settling.Busy.of(camp, Set.of()))) {
      return;
    }
    var updated = camp.warned();
    state().replaceTown(updated);
    var _ =
        settling.persist(
            updated, settling.store().saveTown(updated), Settling.Busy.of(updated, Set.of()));
  }

  /**
   * Turns auto-claim on or off for {@code player}'s holding. A town's owner and assistants may, and
   * a camp's owner.
   */
  public Result<Change<Town>, List<ClaimProblem>> setAutoClaim(UUID player, boolean on) {
    var holding = state().townOf(player);
    if (holding.isEmpty()) {
      return Result.err(List.of(new ClaimProblem.NotInTown()));
    }
    var town = holding.get();
    var refused = AutoClaim.mayToggle(town, player);
    if (refused.isPresent()) {
      return Result.err(List.of(refused.get()));
    }
    if (settling.isBusy(Settling.Busy.of(town, Set.of()))) {
      return Result.err(List.of(new ClaimProblem.Busy()));
    }
    var updated = town.withAutoClaim(on);
    state().replaceTown(updated);
    return Result.ok(
        settling.persist(
            updated, settling.store().saveTown(updated), Settling.Busy.of(updated, Set.of())));
  }

  public Result<Change<Claim>, List<ClaimProblem>> personal(UUID player, ChunkPos chunk) {
    return attempt(player, chunk).flatMap(claiming::personal).map(claim -> replace(claim, true));
  }

  public Result<Change<Claim>, List<ClaimProblem>> shared(UUID player, ChunkPos chunk) {
    return attempt(player, chunk).flatMap(claiming::shared).map(claim -> replace(claim, false));
  }

  /** A saved join of a town. Camps, leaving, and kicks are not joins. */
  public void memberJoined(String town, UUID player) {
    var joined = state().named(town);
    if (joined.isEmpty() || joined.get().isCamp()) {
      return;
    }
    milestones.publish(new TownMilestones.Milestone.Joined(town, player));
  }

  public void invitationAccepted(UUID inviter) {
    milestones.publish(new TownMilestones.Milestone.InvitationAccepted(inviter));
  }

  public void memberInvited(String town, UUID player) {
    milestones.publish(new TownMilestones.Milestone.Invited(town, player));
  }

  /** Founds a town owned by {@code founder}, whose Governor level is {@code governorLevel}. */
  public Result<Change<Town>, List<TownProblem>> found(
      UUID founder, String name, int governorLevel) {
    if (settling.isPlayerBusy(founder)) {
      return Result.err(List.of(new TownProblem.Busy()));
    }
    if (state().heritageNameReserved(name, java.util.Optional.empty())) {
      return Result.err(List.of(new TownProblem.NameTaken(name)));
    }
    var clocks = settling.clocks();
    var founding =
        new Founding(
            founder,
            name,
            TownRules.newId(clocks.random()),
            clocks.time().instant(),
            governorLevel);
    return TownRules.found(founding, state())
        .map(town -> {
          state().addTown(town);
          return settling.persist(
              town,
              settling.store().createTown(town),
              Settling.Busy.of(town, Set.of()),
              () -> milestones.publish(new TownMilestones.Milestone.Founded(town.name(), founder)));
        });
  }

  /** The town {@code player} may delete now, confirmed by repeating its name. */
  public Result<Town, List<TownProblem>> checkDisband(UUID player, String confirmation) {
    return TownRules.disband(player, confirmation, state())
        .flatMap(town ->
            settling.isBusy(Settling.Busy.of(town, Set.of()))
                ? Result.<Town, List<TownProblem>>err(List.of(new TownProblem.Busy()))
                : Result.ok(town));
  }

  /** Deletes {@code player}'s town and durably records its treasury payout for {@link Treasury}. */
  public Result<Change<Town>, List<TownProblem>> disband(UUID player, String confirmation) {
    return checkDisband(player, confirmation)
        .map(town -> {
          var claims = state().claimsOf(town.id());
          var chunks = new HashSet<ChunkPos>();
          claims.forEach(claim -> chunks.add(claim.chunk()));
          return settling.persist(
              town,
              settling.store().deleteTown(TownPayout.of(town)),
              Settling.Busy.of(town, chunks),
              () -> {
                state().removeTown(town.id());
                settling.events().removed(town.id());
              });
        });
  }

  public Result<Change<Claim>, List<ClaimProblem>> claim(UUID player, ChunkPos chunk) {
    return attempt(player, chunk)
        .flatMap(attempt -> {
          var town = withLiveLevel(attempt.town());
          var fresh = new ClaimAttempt(player, town, chunk, attempt.map());
          return claiming.claim(fresh).map(claim -> save(claim, town, attempt.town()));
        });
  }

  private Change<Claim> save(Claim claim, Town town, Town stored) {
    state().addClaim(claim);
    var levelChanged = town.governorLevel() != stored.governorLevel();
    CompletableFuture<Void> write =
        levelChanged
            ? settling.store().addClaimAndSaveTown(claim, now(), town)
            : settling.store().addClaim(claim, now());
    if (levelChanged) {
      state().replaceTown(town);
    }
    return settling.persist(
        claim,
        write,
        Settling.Busy.of(claim),
        () -> {
          settling.events().landChanged(claim.townId());
          state()
              .town(claim.townId())
              .ifPresent(grown -> {
                if (!grown.isCamp()) {
                  milestones.publish(
                      new TownMilestones.Milestone.Grew(
                          grown.id(), grown.name(), state().claimsOf(grown.id()).size()));
                }
              });
        });
  }

  public Result<Change<Claim>, List<ClaimProblem>> unclaim(UUID player, ChunkPos chunk) {
    return attempt(player, chunk)
        .flatMap(claiming::unclaim)
        .map(claim -> {
          return settling.persist(
              claim,
              settling.store().removeClaim(claim.chunk()),
              Settling.Busy.of(claim),
              () -> {
                state().removeClaim(claim.chunk());
                settling.events().landChanged(claim.townId());
              });
        });
  }

  public Result<Change<Claim>, List<ClaimProblem>> setFlag(
      UUID player, ChunkPos chunk, ClaimFlag flag, boolean on) {
    return attempt(player, chunk)
        .flatMap(attempt -> claiming.setFlag(attempt, flag, on))
        .map(claim -> replace(claim, !on));
  }

  /**
   * Switches {@code flag} to {@code on} on every claim of {@code player}'s town. All claims are
   * checked first, so either every changed claim is saved or none is; the value is how many
   * changed.
   */
  public Result<Change<Integer>, List<ClaimProblem>> setFlagEverywhere(
      UUID player, ClaimFlag flag, boolean on) {
    var town = state().townOf(player);
    if (town.isEmpty()) {
      return Result.err(List.of(new ClaimProblem.NotInTown()));
    }
    var changes = new ArrayList<Claim>();
    for (var held : state().claimsOf(town.get().id())) {
      switch (attempt(player, held.chunk()).flatMap(a -> claiming.setFlag(a, flag, on))) {
        case Result.Err<Claim, List<ClaimProblem>>(var problems) -> {
          return Result.err(problems);
        }
        case Result.Ok<Claim, List<ClaimProblem>>(var updated) -> {
          if (!updated.equals(held)) {
            changes.add(updated);
          }
        }
      }
    }
    if (changes.isEmpty()) {
      return Result.ok(new Change<>(0, CompletableFuture.completedFuture(null)));
    }
    var write = settling.store().saveClaims(changes);
    if (!on) {
      changes.forEach(state()::replaceClaim);
    }
    var chunks = changes.stream().map(Claim::chunk).collect(toUnmodifiableSet());
    return Result.ok(
        settling.persist(
            changes.size(),
            write,
            Settling.Busy.of(town.get(), chunks),
            () -> {
              if (on) {
                changes.forEach(state()::replaceClaim);
              }
              settling.events().landChanged(town.get().id());
            }));
  }

  /** Trusts {@code target} (when {@code on}) on the claim at {@code chunk}, or stops trusting. */
  public Result<Change<Claim>, List<ClaimProblem>> trust(
      UUID player, ChunkPos chunk, PlayerRef target, boolean on) {
    return attempt(player, chunk)
        .flatMap(attempt -> claiming.trust(attempt, target, on))
        .map(claim -> replace(claim, !on));
  }

  private Change<Claim> replace(Claim claim, boolean restrictive) {
    var write = settling.store().saveClaim(claim);
    // Protection reads this state on the main thread. Revocations must take effect while the
    // write is pending; a failed write reloads the stored state through Settling.
    if (restrictive) {
      state().replaceClaim(claim);
    }
    return settling.persist(
        claim,
        write,
        Settling.Busy.of(claim),
        () -> {
          if (!restrictive) {
            state().replaceClaim(claim);
          }
          settling.events().landChanged(claim.townId());
        });
  }

  /**
   * Records {@code level} as the Governor level of {@code player}'s town if they own one and it
   * changed, so its limit holds while they are away. Skipped while the town is busy; the next
   * login, logout or claim records it.
   */
  public void recordGovernorLevel(UUID player, int level) {
    var town = state().townOf(player);
    if (town.isEmpty()
        || !town.get().owner().equals(player)
        || town.get().governorLevel() == level
        || settling.isBusy(Settling.Busy.of(town.get(), Set.of()))) {
      return;
    }
    var updated = town.get().withGovernorLevel(level);
    state().replaceTown(updated);
    var _ =
        settling.persist(
            updated, settling.store().saveTown(updated), Settling.Busy.of(updated, Set.of()));
  }

  /** {@code town} with its owner's live Governor level when they are online. */
  public Town withLiveLevel(Town town) {
    if (town.historicalCustody()) return town;
    var live = levels.liveLevel(town.owner());
    return live.isPresent() ? town.withGovernorLevel(live.getAsInt()) : town;
  }

  /** The most chunks {@code town} may hold now. */
  public int maxClaims(Town town) {
    if (town.historicalCustody()) return 0;
    return claiming.limits().maxClaims(withLiveLevel(town));
  }

  private Result<ClaimAttempt, List<ClaimProblem>> attempt(UUID player, ChunkPos chunk) {
    if (settling.isPlayerBusy(player) || settling.isChunkBusy(chunk)) {
      return Result.err(List.of(new ClaimProblem.Busy()));
    }
    return Claiming.attempt(player, state().townOf(player), chunk, state());
  }

  private TownsState state() {
    return settling.state();
  }

  private Instant now() {
    return settling.clocks().time().instant();
  }

  /** True while a save is outstanding or the state is being reloaded, for tests and status. */
  public boolean isSettling() {
    return settling.isSettling();
  }
}
