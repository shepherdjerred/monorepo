package com.shepherdjerred.thestorm.friends.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.app.FriendBook;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class FriendRulesTest {

  private static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");
  private static final FriendsConfig LIMITS = new FriendsConfig(2, 2);
  private static final FriendRules.Terms TERMS = new FriendRules.Terms(LIMITS, NOW);

  private final FriendBook book = new FriendBook();
  private final UUID alice = UUID.randomUUID();
  private final UUID bob = UUID.randomUUID();
  private final UUID carol = UUID.randomUUID();
  private final UUID dave = UUID.randomUUID();

  @Test
  void addingSomeoneSendsARequest() {
    var change = ok(FriendRules.add(book, TERMS, alice, bob));

    assertThat(change).isEqualTo(new FriendChange.Requested(new FriendRequest(alice, bob, NOW)));
    book.apply(change);
    assertThat(book.requested(alice, bob)).isTrue();
    assertThat(book.areFriends(alice, bob)).isFalse();
  }

  @Test
  void nobodyCanBefriendThemselves() {
    assertThat(err(FriendRules.add(book, TERMS, alice, alice))).isEqualTo(new FriendProblem.Self());
    assertThat(err(FriendRules.accept(book, TERMS, alice, alice)))
        .isEqualTo(new FriendProblem.Self());
    assertThat(err(FriendRules.deny(book, alice, alice))).isEqualTo(new FriendProblem.Self());
    assertThat(err(FriendRules.remove(book, alice, alice))).isEqualTo(new FriendProblem.Self());
  }

  @Test
  void aSecondRequestToTheSamePlayerIsRefused() {
    book.apply(ok(FriendRules.add(book, TERMS, alice, bob)));

    assertThat(err(FriendRules.add(book, TERMS, alice, bob)))
        .isEqualTo(new FriendProblem.AlreadyRequested());
  }

  @Test
  void addingSomeoneWhoAlreadyAskedAcceptsTheirRequest() {
    book.apply(ok(FriendRules.add(book, TERMS, alice, bob)));

    var change = ok(FriendRules.add(book, TERMS, bob, alice));

    assertThat(change)
        .isEqualTo(new FriendChange.Befriended(new Friendship(FriendPair.of(alice, bob), NOW)));
    book.apply(change);
    assertThat(book.areFriends(alice, bob)).isTrue();
    assertThat(book.areFriends(bob, alice)).isTrue();
    assertThat(book.requested(alice, bob)).isFalse();
    assertThat(book.incoming(bob)).isEmpty();
    assertThat(book.outgoing(alice)).isEmpty();
  }

  @Test
  void friendsCannotBeAddedAgain() {
    befriend(alice, bob);

    assertThat(err(FriendRules.add(book, TERMS, alice, bob)))
        .isEqualTo(new FriendProblem.AlreadyFriends());
    assertThat(err(FriendRules.add(book, TERMS, bob, alice)))
        .isEqualTo(new FriendProblem.AlreadyFriends());
  }

  @Test
  void acceptingNeedsAPendingRequest() {
    assertThat(err(FriendRules.accept(book, TERMS, bob, alice)))
        .isEqualTo(new FriendProblem.NoRequest());

    book.apply(ok(FriendRules.add(book, TERMS, alice, bob)));

    assertThat(err(FriendRules.accept(book, TERMS, alice, bob)))
        .as("the sender cannot accept their own request")
        .isEqualTo(new FriendProblem.NoRequest());
    book.apply(ok(FriendRules.accept(book, TERMS, bob, alice)));
    assertThat(book.areFriends(alice, bob)).isTrue();
  }

  @Test
  void denyingRemovesTheRequestWithoutAFriendship() {
    assertThat(err(FriendRules.deny(book, bob, alice))).isEqualTo(new FriendProblem.NoRequest());
    book.apply(ok(FriendRules.add(book, TERMS, alice, bob)));

    var change = ok(FriendRules.deny(book, bob, alice));

    assertThat(change).isEqualTo(new FriendChange.Declined(alice, bob));
    book.apply(change);
    assertThat(book.requested(alice, bob)).isFalse();
    assertThat(book.areFriends(alice, bob)).isFalse();
    assertThat(ok(FriendRules.add(book, TERMS, alice, bob)))
        .as("a denied player may ask again")
        .isInstanceOf(FriendChange.Requested.class);
  }

  @Test
  void removingEndsTheFriendshipForBoth() {
    befriend(alice, bob);

    var change = ok(FriendRules.remove(book, bob, alice));

    assertThat(change).isEqualTo(new FriendChange.Unfriended(FriendPair.of(alice, bob)));
    book.apply(change);
    assertThat(book.areFriends(alice, bob)).isFalse();
    assertThat(book.friendsOf(alice)).isEmpty();
    assertThat(book.friendsOf(bob)).isEmpty();
    assertThat(err(FriendRules.remove(book, bob, alice))).isEqualTo(new FriendProblem.NotFriends());
  }

  @Test
  void removingWithdrawsAnUnansweredRequest() {
    book.apply(ok(FriendRules.add(book, TERMS, alice, bob)));

    assertThat(err(FriendRules.remove(book, bob, alice)))
        .as("the recipient denies rather than withdraws")
        .isEqualTo(new FriendProblem.NotFriends());
    var change = ok(FriendRules.remove(book, alice, bob));

    assertThat(change).isEqualTo(new FriendChange.Withdrawn(alice, bob));
    book.apply(change);
    assertThat(book.incoming(bob)).isEmpty();
  }

  @Test
  void aFullFriendsListRefusesRequestsAndAccepts() {
    befriend(alice, bob);
    befriend(alice, carol);

    assertThat(err(FriendRules.add(book, TERMS, alice, dave)))
        .isEqualTo(new FriendProblem.FriendLimit(2));

    book.apply(ok(FriendRules.add(book, TERMS, dave, alice)));
    assertThat(err(FriendRules.accept(book, TERMS, alice, dave)))
        .isEqualTo(new FriendProblem.FriendLimit(2));
    assertThat(err(FriendRules.add(book, TERMS, alice, dave)))
        .as("adding back is an accept, refused the same way")
        .isEqualTo(new FriendProblem.FriendLimit(2));
  }

  @Test
  void acceptingSomeoneWhoseListIsFullIsRefused() {
    befriend(alice, bob);
    book.apply(ok(FriendRules.add(book, TERMS, alice, dave)));
    befriend(alice, carol);

    assertThat(err(FriendRules.accept(book, TERMS, dave, alice)))
        .isEqualTo(new FriendProblem.TheirFriendLimit(2));
  }

  @Test
  void pendingRequestsAreCappedForSenderAndRecipient() {
    var eve = UUID.randomUUID();
    book.apply(ok(FriendRules.add(book, TERMS, alice, bob)));
    book.apply(ok(FriendRules.add(book, TERMS, alice, carol)));

    assertThat(err(FriendRules.add(book, TERMS, alice, dave)))
        .isEqualTo(new FriendProblem.PendingLimit(2));

    book.apply(ok(FriendRules.add(book, TERMS, dave, bob)));
    assertThat(err(FriendRules.add(book, TERMS, eve, bob)))
        .isEqualTo(new FriendProblem.TheirPendingLimit());
  }

  @Test
  void pairsHaveOneOrderWhicheverWayTheyAreBuilt() {
    assertThat(FriendPair.of(alice, bob)).isEqualTo(FriendPair.of(bob, alice));
    assertThat(FriendPair.of(alice, bob).other(alice)).isEqualTo(bob);
    assertThat(FriendPair.of(alice, bob).contains(carol)).isFalse();
  }

  @Test
  void configRejectsNonPositiveLimits() {
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> new FriendsConfig(0, 1))
        .isInstanceOf(IllegalArgumentException.class);
    org.assertj.core.api.Assertions.assertThatThrownBy(() -> new FriendsConfig(1, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private void befriend(UUID a, UUID b) {
    book.apply(new FriendChange.Befriended(new Friendship(FriendPair.of(a, b), NOW)));
  }

  private static FriendChange ok(Result<FriendChange, FriendProblem> result) {
    return switch (result) {
      case Result.Ok<FriendChange, FriendProblem>(var value) -> value;
      case Result.Err<FriendChange, FriendProblem>(var problem) ->
          throw new AssertionError("refused: " + problem);
    };
  }

  private static FriendProblem err(Result<FriendChange, FriendProblem> result) {
    return switch (result) {
      case Result.Ok<FriendChange, FriendProblem>(var value) ->
          throw new AssertionError("accepted: " + value);
      case Result.Err<FriendChange, FriendProblem>(var problem) -> problem;
    };
  }
}
