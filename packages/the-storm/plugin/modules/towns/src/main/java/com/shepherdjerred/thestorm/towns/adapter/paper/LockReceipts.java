package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.Recap;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.lock.LockBatch;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Derive personal notices from committed changes, including partial undo. Never broadcast public
 * locks.
 */
final class LockReceipts {
  private final ModuleContext context;
  private final TownsState towns;
  private final Instant now;
  private final LockAccess access;
  private final Map<Notice, Integer> counts = new LinkedHashMap<>();

  private record Notice(UUID owner, UUID player, String action, Optional<Instant> until) {
    Recap.LockUpdate update(int count) {
      return new Recap.LockUpdate(owner, player, action, new Recap.LockBatch(count, until));
    }
  }

  private LockReceipts(ModuleContext context, TownsState towns) {
    this.context = context;
    this.towns = towns;
    now = context.time().instant();
    access = new LockAccess(towns, new LockFriends(context.services()), InstantSource.fixed(now));
  }

  static void publish(ModuleContext context, TownsState towns, List<LockBatch.Edit> edits) {
    context
        .services()
        .find(Recap.class)
        .ifPresent(recap -> {
          var batch = new LockReceipts(context, towns);
          for (var edit : edits) batch.collect(edit.before(), edit.after());
          batch.counts.forEach((notice, count) -> recap.lock(notice.update(count)));
        });
  }

  private void collect(Lock original, Lock committed) {
    var before = original.activeAt(now);
    var after = committed.activeAt(now);
    var players = new HashSet<UUID>();
    players.addAll(before.trusted().keySet());
    players.addAll(after.trusted().keySet());
    groups(players, before, after);
    for (var player : players) {
      if (after.ownedByPlayer(player)) continue;
      var until = Optional.ofNullable(after.sharing().expiries().get(player));
      Optional<LockGrant> changed;
      if (before.trusted().get(player) != after.trusted().get(player)
          || !Optional.ofNullable(before.sharing().expiries().get(player)).equals(until)) {
        // A direct grant changed even if the player can still open through another route.
        changed = Optional.ofNullable(after.trusted().get(player));
      } else {
        changed = effective(after, player);
        if (changed.equals(effective(before, player))) continue;
      }
      counts.merge(new Notice(after.owner(), player, action(changed), until), 1, Integer::sum);
    }
  }

  private static String action(Optional<LockGrant> grant) {
    return grant
        .map(value ->
            switch (value) {
              case USE -> "open";
              case MANAGE -> "move";
              case ADMIN -> "admin";
            })
        .orElse("remove");
  }

  private Optional<LockGrant> effective(Lock lock, UUID player) {
    var at = towns.claimAt(lock.blocks().iterator().next().chunk()).map(Claim::townId);
    if (access.breaking(lock, player, false, at).isPresent()) return Optional.of(LockGrant.MANAGE);
    boolean group =
        !lock.options().groups().isEmpty()
            && Optional.ofNullable(context.plugin().getServer().getPlayer(player))
                .filter(online -> LockGroups.includes(online, lock))
                .isPresent();
    var approach = new LockAccess.Approach(at, false, group);
    return access.open(lock, player, false, approach).map(ignored -> LockGrant.USE);
  }

  private void groups(Set<UUID> players, Lock before, Lock after) {
    var owner = before.owner();
    if (before.options().sharedWithFriends() != after.options().sharedWithFriends()) {
      context
          .services()
          .find(Friends.class)
          .ifPresent(friends -> players.addAll(friends.friendsOf(owner)));
    }
    var old = before.sharing().groups();
    var next = after.sharing().groups();
    if (before.options().sharedWithTown() != after.options().sharedWithTown()
        || !old.town().equals(next.town())
        || old.townMove() != next.townMove()) {
      towns
          .townIdOf(owner)
          .filter(id -> before.sharedWith(id) || after.sharedWith(id))
          .ifPresent(id -> members(players, id));
    }
    if (!old.nation().equals(next.nation())) nationMembers(players, before, after);
    if (!before.options().towns().equals(after.options().towns())) {
      before.options().towns().forEach(id -> members(players, id));
      after.options().towns().forEach(id -> members(players, id));
    }
  }

  private void nationMembers(Set<UUID> players, Lock before, Lock after) {
    var old = before.sharing().groups().nation();
    var next = after.sharing().groups().nation();
    towns
        .townIdOf(before.owner())
        .flatMap(towns.land().nations()::of)
        .filter(
            nation -> old.equals(Optional.of(nation.id())) || next.equals(Optional.of(nation.id())))
        .ifPresent(nation -> nation.towns().forEach(id -> members(players, id)));
  }

  private void members(Set<UUID> players, UUID id) {
    towns.town(id).ifPresent(town -> players.addAll(town.members().keySet()));
  }
}
