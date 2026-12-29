package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.FriendAccess;
import com.shepherdjerred.thestorm.towns.app.FriendImpact;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.Settling;
import java.util.Optional;

/** Read the same live friendship and group membership used at the lock. */
public final class TownFriendAccess {
  private TownFriendAccess() {}

  public static void install(ModuleContext context, Settling settling, LockService locks) {
    var server = context.plugin().getServer();
    var friends = new LockFriends(context.services());
    var impact =
        new FriendImpact(
            settling.state(),
            locks.book(),
            new FriendImpact.Membership(
                friends::areFriends,
                (id, lock) ->
                    Optional.ofNullable(server.getPlayer(id))
                        .filter(player -> LockGroups.includes(player, lock))
                        .isPresent()),
            context.time());
    context
        .services()
        .provide(
            FriendAccess.class,
            (owner, other) ->
                settling.isSettling() || locks.isSettling()
                    ? Optional.empty()
                    : Optional.of(impact.project(owner, other)));
  }
}
