package com.shepherdjerred.thestorm.friends.domain;

/** Why a friend command was refused. */
public sealed interface FriendProblem {

  /** A player tried to befriend themselves. */
  record Self() implements FriendProblem {}

  record AlreadyFriends() implements FriendProblem {}

  /** The actor already has a pending request to that player. */
  record AlreadyRequested() implements FriendProblem {}

  /** That player has no pending request to the actor. */
  record NoRequest() implements FriendProblem {}

  /** The two are not friends, and the actor has no request to withdraw. */
  record NotFriends() implements FriendProblem {}

  /** The actor already has {@code max} friends. */
  record FriendLimit(int max) implements FriendProblem {}

  /** The other player already has {@code max} friends. */
  record TheirFriendLimit(int max) implements FriendProblem {}

  /** The actor already has {@code max} unanswered requests out. */
  record PendingLimit(int max) implements FriendProblem {}

  /** The other player already has as many requests waiting as they can hold. */
  record TheirPendingLimit() implements FriendProblem {}

  /** Friends are being reloaded after a failed save; try again shortly. */
  record Busy() implements FriendProblem {}

  record Stale() implements FriendProblem {}

  record SenderReview() implements FriendProblem {}

  record Unavailable() implements FriendProblem {}
}
