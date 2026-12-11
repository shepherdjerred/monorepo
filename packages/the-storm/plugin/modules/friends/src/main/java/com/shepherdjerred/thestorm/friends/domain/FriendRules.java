package com.shepherdjerred.thestorm.friends.domain;

import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Instant;
import java.util.UUID;

/**
 * Friendship rules. Friendship is mutual: one player asks and the other accepts. Asking someone who
 * has already asked you accepts their request instead.
 */
public final class FriendRules {

  private FriendRules() {}

  /** What a rule needs beyond the graph and the two players: the limits and the time. */
  public record Terms(FriendsConfig limits, Instant now) {}

  /** {@code actor} asks {@code target} to be friends, or accepts their pending request. */
  public static Result<FriendChange, FriendProblem> add(
      FriendGraph graph, Terms terms, UUID actor, UUID target) {
    if (actor.equals(target)) {
      return Result.err(new FriendProblem.Self());
    }
    if (graph.areFriends(actor, target)) {
      return Result.err(new FriendProblem.AlreadyFriends());
    }
    if (graph.requested(target, actor)) {
      return befriend(graph, terms, actor, target);
    }
    if (graph.requested(actor, target)) {
      return Result.err(new FriendProblem.AlreadyRequested());
    }
    if (graph.friendsOf(actor).size() >= terms.limits().maxFriends()) {
      return Result.err(new FriendProblem.FriendLimit(terms.limits().maxFriends()));
    }
    if (graph.outgoing(actor).size() >= terms.limits().maxPendingRequests()) {
      return Result.err(new FriendProblem.PendingLimit(terms.limits().maxPendingRequests()));
    }
    if (graph.incoming(target).size() >= terms.limits().maxPendingRequests()) {
      return Result.err(new FriendProblem.TheirPendingLimit());
    }
    return Result.ok(new FriendChange.Requested(new FriendRequest(actor, target, terms.now())));
  }

  /** {@code actor} accepts {@code sender}'s pending request. */
  public static Result<FriendChange, FriendProblem> accept(
      FriendGraph graph, Terms terms, UUID actor, UUID sender) {
    if (actor.equals(sender)) {
      return Result.err(new FriendProblem.Self());
    }
    if (graph.areFriends(actor, sender)) {
      return Result.err(new FriendProblem.AlreadyFriends());
    }
    if (!graph.requested(sender, actor)) {
      return Result.err(new FriendProblem.NoRequest());
    }
    return befriend(graph, terms, actor, sender);
  }

  /** {@code actor} turns down {@code sender}'s pending request. */
  public static Result<FriendChange, FriendProblem> deny(
      FriendGraph graph, UUID actor, UUID sender) {
    if (actor.equals(sender)) {
      return Result.err(new FriendProblem.Self());
    }
    if (!graph.requested(sender, actor)) {
      return Result.err(new FriendProblem.NoRequest());
    }
    return Result.ok(new FriendChange.Declined(sender, actor));
  }

  /**
   * {@code actor} ends their friendship with {@code other}, or, when they are not friends,
   * withdraws the request {@code actor} sent them.
   */
  public static Result<FriendChange, FriendProblem> remove(
      FriendGraph graph, UUID actor, UUID other) {
    if (actor.equals(other)) {
      return Result.err(new FriendProblem.Self());
    }
    if (graph.areFriends(actor, other)) {
      return Result.ok(new FriendChange.Unfriended(FriendPair.of(actor, other)));
    }
    if (graph.requested(actor, other)) {
      return Result.ok(new FriendChange.Withdrawn(actor, other));
    }
    return Result.err(new FriendProblem.NotFriends());
  }

  private static Result<FriendChange, FriendProblem> befriend(
      FriendGraph graph, Terms terms, UUID actor, UUID other) {
    if (graph.friendsOf(actor).size() >= terms.limits().maxFriends()) {
      return Result.err(new FriendProblem.FriendLimit(terms.limits().maxFriends()));
    }
    if (graph.friendsOf(other).size() >= terms.limits().maxFriends()) {
      return Result.err(new FriendProblem.TheirFriendLimit(terms.limits().maxFriends()));
    }
    return Result.ok(
        new FriendChange.Befriended(new Friendship(FriendPair.of(actor, other), terms.now())));
  }
}
