package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.AccessSupport;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Intent;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Operation;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Plan;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Snapshot;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Target;
import com.shepherdjerred.thestorm.core.players.PlayerIdText;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.app.AccessService;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.TownClaimLimits;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * Resolve explicit coordinates and lock ids without loading worlds or reading container contents.
 */
record GrantSupport(ModuleContext context, TownService towns, LockService locks) {
  private static final Pattern CHUNK =
      Pattern.compile("([a-zA-Z0-9_.-]+)\\.(-?[0-9]+)\\.(-?[0-9]+)");

  void install() {
    context
        .services()
        .provide(TownClaimLimits.class, towns.claimLimits(context.scheduler().mainThread()));
    context.services().provide(AccessSupport.Claim.class, this::claim);
    context.services().provide(AccessSupport.Lock.class, this::lock);
  }

  private Optional<Plan> lock(Target target, Intent intent) {
    if (locks.isSettling() || towns.settling().isSettling()) return Optional.empty();
    var found =
        PlayerIdText.parse(target.scope())
            .flatMap(locks.book()::byId)
            .filter(lock -> lock.owner().equals(target.owner()) && !lock.restoration().imported());
    if (found.isEmpty()) return Optional.empty();
    var lock = found.orElseThrow().activeAt(context.time().instant());
    var block =
        lock.blocks().stream()
            .min(java.util.Comparator.comparing(BlockPos::toString))
            .orElseThrow();
    var place =
        TownsCopy.supportLock(lock.id().toString(), block.world(), block.x(), block.y(), block.z());
    var other = target.other();
    var before = rights(lock, other, block);
    if (intent.operation() == Operation.OVERRIDE) {
      if (!target.owner().equals(other)) return Optional.empty();
      var snapshot =
          new Snapshot(
              target, place, new AccessSupport.Change(before, TownsCopy.supportRemoved()), lock);
      return Optional.of(
          new Plan(
              snapshot, Optional.of(() -> saved(locks.unlock(block, true))), Optional.empty()));
    }
    if (intent.timed()) return timedLock(target, intent, lock, block);
    var removed = lock.withoutTrust(other);
    var snapshot =
        new Snapshot(
            target, place, new AccessSupport.Change(before, rights(removed, other, block)), lock);
    if (!lock.trusted().containsKey(other)) return Optional.of(Plan.inspect(snapshot));
    return Optional.of(
        new Plan(
            snapshot,
            Optional.of(
                () -> saved(locks.trust(target.owner(), block, player(target), Optional.empty()))),
            Optional.of(() -> restoreLock(snapshot, removed, block))));
  }

  private Optional<Plan> timedLock(Target target, Intent intent, Lock lock, BlockPos block) {
    if (target.owner().equals(target.other())) return Optional.empty();
    var previous = Optional.ofNullable(lock.trusted().get(target.other()));
    var until =
        intent.until(
            previous.isPresent(),
            Optional.ofNullable(lock.sharing().expiries().get(target.other())));
    if (until.isEmpty()) return Optional.empty();
    var grant = previous.orElse(LockGrant.USE);
    var next = lock.withTrust(target.other(), grant, until);
    var change =
        new AccessSupport.Change(
            rights(lock, target.other(), block), rights(next, target.other(), block));
    var place =
        TownsCopy.supportLock(lock.id().toString(), block.world(), block.x(), block.y(), block.z());
    var snapshot = new Snapshot(target, place, change, lock);
    var invitation = new LockGrant.Named(player(target), Optional.of(grant), until);
    return Optional.of(
        new Plan(
            snapshot,
            Optional.of(() -> saved(locks.trust(lock.owner(), block, invitation))),
            Optional.of(() -> restoreLock(snapshot, next, block))));
  }

  private Optional<Plan> restoreLock(Snapshot original, Lock removed, BlockPos block) {
    var target = original.target();
    var old = (Lock) original.revision();
    var until = Optional.ofNullable(old.sharing().expiries().get(target.other()));
    if (until.filter(time -> !context.time().instant().isBefore(time)).isPresent())
      return Optional.empty();
    if (locks.book().byId(old.id()).filter(removed::equals).isEmpty()) return Optional.empty();
    var snapshot =
        new Snapshot(
            target,
            original.place(),
            new AccessSupport.Change(
                /* before= */ original.after(), /* after= */ original.before()),
            removed);
    return Optional.of(
        new Plan(
            snapshot,
            Optional.of(() ->
                saved(
                    locks.trust(
                        old.owner(),
                        block,
                        new LockGrant.Named(
                            player(target),
                            Optional.ofNullable(old.trusted().get(target.other())),
                            until)))),
            Optional.empty()));
  }

  private String rights(Lock lock, UUID player, BlockPos block) {
    var state = towns.settling().state();
    var access = new LockAccess(state, new LockFriends(context.services()), context.time());
    var group =
        Optional.ofNullable(context.plugin().getServer().getPlayer(player))
            .filter(online -> LockGroups.includes(online, lock))
            .isPresent();
    var town = state.claimAt(block.chunk()).map(Claim::townId);
    var open = access.open(lock, player, false, new LockAccess.Approach(town, false, group));
    var move = access.breaking(lock, player, false, town);
    var detail =
        TownsCopy.supportMode(
            lock.options().type().name(), TownsCopy.supportRights(source(open), source(move)));
    if (context.plugin().getServer().getPlayer(player) == null
        && !lock.options().groups().isEmpty()) detail += " " + TownsCopy.supportGroupUnknown();
    return describe(detail, Optional.ofNullable(lock.sharing().expiries().get(player)));
  }

  private static String source(Optional<LockAccess.Right> right) {
    return right
        .map(value ->
            switch (value) {
              case OWNER -> TownsCopy.supportOwner();
              case TRUSTED -> TownsCopy.supportTrusted();
              case FRIEND -> TownsCopy.supportFriend();
              case TOWN -> TownsCopy.supportTown();
              case NATION -> TownsCopy.supportNation();
              case BYPASS -> TownsCopy.supportStaff();
              case PUBLIC -> TownsCopy.supportPublic();
              case PASSWORD -> TownsCopy.supportPassword();
            })
        .orElseGet(TownsCopy::supportNone);
  }

  private Optional<Plan> claim(Target target, Intent intent) {
    if (intent.operation() == Operation.OVERRIDE || towns.settling().isSettling())
      return Optional.empty();
    var state = towns.settling().state();
    var found = chunk(target.scope()).flatMap(state::claimAt);
    if (found.isEmpty()) return Optional.empty();
    var claim = found.orElseThrow();
    var owner =
        claim
            .resident()
            .map(target.owner()::equals)
            .orElseGet(() -> state.manages(target.owner(), claim.townId()));
    if (!owner) return Optional.empty();
    var kind = claim.resident().isPresent() ? LandReceipt.Kind.HOME : LandReceipt.Kind.TRUST;
    var key = new LandReceipt.Key(claim.townId(), target.other(), kind, Optional.of(claim.chunk()));
    var prior = state.land().grants().get(key);
    var previous =
        prior
            .filter(receipt -> receipt.active(context.time().instant()))
            .flatMap(LandReceipt::expires);
    var before = describe(land(claim, target.other()), previous);
    if (intent.timed()) return timedClaim(target, intent, new Land(claim, prior), before);
    var next = claim.withTrust(target.other(), false);
    var snapshot =
        new Snapshot(
            target,
            claim.chunk().toString(),
            new AccessSupport.Change(before, land(next, target.other())),
            List.of(claim, prior));
    if (!claim.trusted().contains(target.other())) return Optional.of(Plan.inspect(snapshot));
    return Optional.of(
        new Plan(
            snapshot,
            Optional.of(
                () -> saved(towns.trust(target.owner(), claim.chunk(), player(target), false))),
            Optional.of(() -> restoreClaim(snapshot, next, prior.flatMap(LandReceipt::expires)))));
  }

  private static String describe(String text, Optional<Instant> until) {
    return until.map(time -> TownsCopy.supportUntil(text, time.toString())).orElse(text);
  }

  private record Land(Claim claim, Optional<LandReceipt> prior) {}

  private Optional<Plan> timedClaim(Target target, Intent intent, Land land, String before) {
    var claim = land.claim();
    if (target.owner().equals(target.other())) return Optional.empty();
    var active =
        claim.trusted().contains(target.other())
            && land.prior().map(prior -> prior.active(context.time().instant())).orElse(true);
    var until = intent.until(active, land.prior().flatMap(LandReceipt::expires));
    if (until.isEmpty()) return Optional.empty();
    var change = new AccessSupport.Change(before, describe(TownsCopy.supportGranted(), until));
    var snapshot = new Snapshot(target, target.scope(), change, land);
    return Optional.of(
        new Plan(
            snapshot,
            Optional.of(() -> saveLand(target, claim, true, until)),
            active
                ? Optional.empty()
                : Optional.of(() -> revokeNew(snapshot, claim.withTrust(target.other(), true)))));
  }

  private Optional<Plan> revokeNew(Snapshot original, Claim expected) {
    if (towns.settling().state().claimAt(expected.chunk()).filter(expected::equals).isEmpty())
      return Optional.empty();
    return claim(original.target(), new Intent(Operation.REVOKE, context.time().instant()))
        .map(plan -> new Plan(plan.snapshot(), plan.apply(), Optional.empty()));
  }

  private CompletableFuture<Boolean> saveLand(
      Target target, Claim claim, boolean grant, Optional<Instant> until) {
    var duration = until.map(time -> Duration.between(context.time().instant(), time));
    return saved(
        towns.trust(
            target.owner(),
            claim.chunk(),
            new AccessService.Trust(player(target), grant, duration)));
  }

  private Optional<Plan> restoreClaim(Snapshot original, Claim removed, Optional<Instant> expires) {
    var target = original.target();
    var current = claim(target, new Intent(Operation.REVOKE, context.time().instant()));
    if (current.isEmpty()
        || towns.settling().state().claimAt(removed.chunk()).filter(removed::equals).isEmpty()) {
      return Optional.empty();
    }
    if (expires.filter(time -> !context.time().instant().isBefore(time)).isPresent())
      return Optional.empty();
    var snapshot =
        new Snapshot(
            target,
            original.place(),
            new AccessSupport.Change(
                /* before= */ original.after(), /* after= */ original.before()),
            current.orElseThrow().snapshot().revision());
    return Optional.of(
        new Plan(
            snapshot,
            Optional.of(() -> saveLand(target, removed, true, expires)),
            Optional.empty()));
  }

  private String land(Claim claim, UUID other) {
    var result =
        towns.settling().state().access(other, claim, new Act(Action.BUILD, Subject.BLOCK));
    if (result.level() == TrustLevel.GUEST) return TownsCopy.supportGuest();
    var sources =
        result.sources().stream()
            .sorted()
            .map(source ->
                switch (source) {
                  case MEMBER -> TownsCopy.supportTown();
                  case RESIDENT -> TownsCopy.supportOwner();
                  case FRIEND -> TownsCopy.supportFriend();
                  case BUILDER, TRUST -> TownsCopy.supportInvitation();
                  case NATION, ALLIANCE -> TownsCopy.supportNation();
                  case PUBLIC -> TownsCopy.supportPublic();
                  case GUEST -> TownsCopy.supportGuest();
                })
            .collect(Collectors.joining(", "));
    return TownsCopy.supportClaim(sources.isEmpty() ? TownsCopy.supportNone() : sources);
  }

  private static Optional<ChunkPos> chunk(String input) {
    var match = CHUNK.matcher(input);
    if (!match.matches()) return Optional.empty();
    try {
      return Optional.of(
          new ChunkPos(
              match.group(1), Integer.parseInt(match.group(2)), Integer.parseInt(match.group(3))));
    } catch (NumberFormatException invalid) {
      return Optional.empty();
    }
  }

  private static PlayerRef player(Target target) {
    return new PlayerRef(target.other(), target.account());
  }

  private static <T, E> CompletableFuture<Boolean> saved(Result<Change<T>, E> result) {
    return result.fold(
        change -> change.saved().thenApply(done -> true),
        error -> CompletableFuture.completedFuture(false));
  }
}
