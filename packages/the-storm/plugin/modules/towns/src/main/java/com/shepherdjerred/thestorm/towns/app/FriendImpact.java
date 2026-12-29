package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.players.FriendAccess.Area;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Basis;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Capability;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Effect;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Impact;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Position;
import com.shepherdjerred.thestorm.core.players.FriendAccess.Scope;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict.Source;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.town.ClaimTrust;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.function.BiPredicate;

/** Evaluate one direction only. Never mutate the live graph to simulate a friendship. */
public record FriendImpact(
    TownsState state, LockBook locks, Membership membership, InstantSource clock) {
  public record Membership(BiPredicate<UUID, UUID> friends, BiPredicate<UUID, Lock> groupMember) {}

  private static final List<Permission> RIGHTS =
      List.of(
          new Permission(new Act(Action.BUILD, Subject.BLOCK), Capability.BUILD),
          new Permission(new Act(Action.BREAK, Subject.BLOCK), Capability.BREAK),
          new Permission(new Act(Action.OPEN_CONTAINER, Subject.CONTAINER), Capability.USE_STORAGE),
          new Permission(new Act(Action.INTERACT, Subject.DOOR), Capability.USE_CONTROLS));

  private record Permission(Act act, Capability capability) {}

  public Impact project(UUID owner, UUID other) {
    var effects = new ArrayList<Effect>();
    var pair = new Pair(owner, other);
    state
        .townOf(owner)
        .ifPresent(town -> {
          for (var claim : state.claimsOf(town.id())) {
            if (claim.resident().isPresent() && !claim.resident().orElseThrow().equals(owner))
              continue;
            land(effects, pair, town, claim);
          }
        });
    var without =
        new LockAccess(
            state, (a, b) -> !pair.matches(a, b) && membership.friends().test(a, b), clock);
    var with =
        new LockAccess(
            state, (a, b) -> pair.matches(a, b) || membership.friends().test(a, b), clock);
    for (var stored : locks.all()) {
      if (!stored.owner().equals(owner) || stored.restoration().imported()) continue;
      var lock = stored.activeAt(clock.instant());
      var block =
          lock.blocks().stream()
              .min(
                  Comparator.comparing(BlockPos::world)
                      .thenComparingInt(BlockPos::x)
                      .thenComparingInt(BlockPos::y)
                      .thenComparingInt(BlockPos::z))
              .orElseThrow();
      var approach =
          new LockAccess.Approach(
              state.claimAt(block.chunk()).map(Claim::townId),
              false,
              membership.groupMember().test(other, lock));
      var basis = lockBasis(new View(lock, other, approach), without, with);
      effects.add(
          new Effect(
              new Scope(Area.LOCK, lock.id(), ""),
              new Position(block.world(), block.x(), block.y(), block.z()),
              Capability.OPEN_LOCK,
              basis));
    }
    return new Impact(effects);
  }

  private record View(Lock lock, UUID other, LockAccess.Approach approach) {}

  private static Basis lockBasis(View view, LockAccess without, LockAccess with) {
    var lock = view.lock();
    var other = view.other();
    var approach = view.approach();
    if (without.movement(lock, other, false, approach) != LockAccess.Movement.FULL) {
      return with.movement(lock, other, false, approach) == LockAccess.Movement.FULL
          ? Basis.FRIEND
          : Basis.PROTECTED;
    }
    if (lock.trusted().containsKey(other)) return Basis.INVITATION;
    if (approach.groupMember()) return Basis.GROUP;
    return switch (without.open(lock, other, false, approach).orElseThrow()) {
      case PUBLIC -> Basis.PUBLIC;
      case NATION -> Basis.NATION;
      default -> Basis.MEMBER;
    };
  }

  private void land(List<Effect> effects, Pair pair, Town town, Claim claim) {
    var area = claim.resident().isPresent() ? Area.HOME : town.isCamp() ? Area.CAMP : Area.TOWN;
    var chunk = claim.chunk();
    ClaimTrust.Friends without = (a, b) -> !pair.matches(a, b) && membership.friends().test(a, b);
    ClaimTrust.Friends with = (a, b) -> pair.matches(a, b) || membership.friends().test(a, b);
    for (var right : RIGHTS) {
      var old = state.access(pair.other(), claim, right.act(), without);
      var next = state.access(pair.other(), claim, right.act(), with);
      var capability = right.capability();
      if (next.level() == TrustLevel.GUEST && capability == Capability.BUILD) {
        capability = Capability.PLACE_AND_RECOVER;
      }
      if (next.level() == TrustLevel.GUEST && capability == Capability.BREAK) continue;
      var basis = basis(old, next, capability);
      effects.add(
          new Effect(
              new Scope(area, town.id(), town.name()),
              new Position(chunk.world(), chunk.x(), 0, chunk.z()),
              capability,
              basis));
    }
  }

  private static Basis basis(LandVerdict old, LandVerdict next, Capability capability) {
    var sources = old.sources();
    if (sources.contains(Source.RESIDENT) || sources.contains(Source.MEMBER)) return Basis.MEMBER;
    if (sources.contains(Source.PUBLIC)) return Basis.PUBLIC;
    if (sources.contains(Source.TRUST) || sources.contains(Source.BUILDER)) return Basis.INVITATION;
    if (old.level() == TrustLevel.GUEST && capability == Capability.PLACE_AND_RECOVER) {
      return guestSource(old);
    }
    if (old.level() == TrustLevel.TRUSTED || old.level() == TrustLevel.OWNER) return Basis.GROUP;
    if (next.sources().contains(Source.FRIEND)) return Basis.FRIEND;
    if (next.gate().filter(gate -> gate == LandVerdict.Gate.OUTSIDE_BUILDERS).isPresent()) {
      return Basis.OUTSIDE_BUILDERS;
    }
    return Basis.PROTECTED;
  }

  private static Basis guestSource(LandVerdict old) {
    if (old.sources().contains(Source.GUEST)) return Basis.INVITATION;
    if (old.sources().contains(Source.NATION)) return Basis.NATION;
    return Basis.GROUP;
  }

  private record Pair(UUID owner, UUID other) {
    boolean matches(UUID a, UUID b) {
      return (owner.equals(a) && other.equals(b)) || (owner.equals(b) && other.equals(a));
    }
  }
}
