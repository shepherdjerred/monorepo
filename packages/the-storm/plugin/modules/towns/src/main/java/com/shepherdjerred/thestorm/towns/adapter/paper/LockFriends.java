package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.town.ClaimTrust;
import java.util.OptionalInt;
import java.util.UUID;

/**
 * Friends as locks and claims see them. The friends module can be switched off, so each read looks
 * the port up again: with it off nobody is anyone's friend and no friend-based access applies. Main
 * thread only.
 */
final class LockFriends implements LockAccess.Friends, ClaimTrust.Friends {

  private final Services services;

  LockFriends(Services services) {
    this.services = services;
  }

  @Override
  public boolean areFriends(UUID a, UUID b) {
    return services.find(Friends.class).map(friends -> friends.areFriends(a, b)).orElse(false);
  }

  /** How many friends {@code player} has, or empty while the friends module is off. */
  OptionalInt count(UUID player) {
    return services
        .find(Friends.class)
        .map(friends -> OptionalInt.of(friends.friendsOf(player).size()))
        .orElseGet(OptionalInt::empty);
  }
}
