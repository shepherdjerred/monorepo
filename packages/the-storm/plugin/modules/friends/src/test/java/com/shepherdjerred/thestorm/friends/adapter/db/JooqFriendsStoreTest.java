package com.shepherdjerred.thestorm.friends.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.friends.app.Suggestion;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendPair;
import com.shepherdjerred.thestorm.friends.domain.FriendRequest;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.Friendship;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Every change round-trips through the shipped schema, and a reset forgets one account. */
final class JooqFriendsStoreTest {

  private static final Instant SENT = Instant.parse("2026-12-09T12:00:00Z");
  private static final Instant LATER = Instant.parse("2026-12-09T12:05:00Z");

  @TempDir Path directory;

  private final UUID alice = UUID.randomUUID();
  private final UUID bob = UUID.randomUUID();
  private final UUID carol = UUID.randomUUID();

  @Test
  void changesAndSettingsSurviveARestart() throws Exception {
    try (var db = open()) {
      var store = new JooqFriendsStore(db);
      await(store.save(new FriendChange.Requested(new FriendRequest(alice, bob, SENT))));
      await(store.save(new FriendChange.Requested(new FriendRequest(bob, alice, SENT))));
      await(store.save(new FriendChange.Requested(new FriendRequest(carol, alice, SENT))));
      await(
          store.save(
              new FriendChange.Befriended(new Friendship(FriendPair.of(alice, bob), LATER))));
      await(store.saveSettings(alice, new FriendSettings(false, true)));
      await(store.saveSettings(alice, new FriendSettings(false, false)));
      await(store.saveSettings(bob, new FriendSettings(true, true)));
    }
    try (var db = open()) {
      var loaded = await(new JooqFriendsStore(db).loadAll());

      assertThat(loaded.friendships())
          .containsExactly(new Friendship(FriendPair.of(alice, bob), LATER));
      assertThat(loaded.requests())
          .as("befriending answers the requests both ways")
          .containsExactly(new FriendRequest(carol, alice, SENT));
      assertThat(loaded.settings())
          .isEqualTo(
              Map.of(alice, new FriendSettings(false, false), bob, new FriendSettings(true, true)));
    }
  }

  @Test
  void requestRenewalConsentAndDeclinedSuggestionsSurviveRestart() throws Exception {
    var pending = new FriendRequest(alice, bob, LATER, "renewed");
    var pair = new Friendship(FriendPair.of(bob, carol), LATER, "low", "high");
    try (var db = open()) {
      var store = new JooqFriendsStore(db);
      await(store.save(new FriendChange.Requested(new FriendRequest(alice, bob, SENT))));
      await(store.save(new FriendChange.Requested(pending)));
      await(store.save(new FriendChange.Befriended(pair)));
      await(store.save(new FriendChange.Requested(new FriendRequest(carol, alice, SENT))));
      await(store.save(new FriendChange.Declined(carol, alice)));
      await(store.saveSuggestion(new Suggestion(bob, alice, SENT, false)));
      await(store.saveSettings(alice, new FriendSettings(true, false, false)));
    }
    try (var db = open()) {
      var loaded = await(new JooqFriendsStore(db).loadAll());
      assertThat(loaded.requests()).containsExactly(pending);
      assertThat(loaded.friendships()).containsExactly(pair);
      assertThat(loaded.suggestions())
          .containsExactlyInAnyOrder(
              Suggestion.declined(carol, alice), new Suggestion(bob, alice, SENT, false));
      assertThat(loaded.settings()).containsEntry(alice, new FriendSettings(true, false, false));
    }
  }

  @Test
  void declinesWithdrawalsAndRemovalsDeleteRows() throws Exception {
    try (var db = open()) {
      var store = new JooqFriendsStore(db);
      await(store.save(new FriendChange.Requested(new FriendRequest(alice, bob, SENT))));
      await(store.save(new FriendChange.Requested(new FriendRequest(carol, bob, SENT))));
      await(
          store.save(
              new FriendChange.Befriended(new Friendship(FriendPair.of(alice, carol), SENT))));
      await(store.save(new FriendChange.Declined(alice, bob)));
      await(store.save(new FriendChange.Withdrawn(carol, bob)));
      await(store.save(new FriendChange.Unfriended(FriendPair.of(carol, alice))));

      var loaded = await(store.loadAll());

      assertThat(loaded.friendships()).isEmpty();
      assertThat(loaded.requests()).isEmpty();
    }
  }

  @Test
  void resetForgetsEverythingOfOneAccountOnly() throws Exception {
    try (var db = open()) {
      var store = new JooqFriendsStore(db);
      await(
          store.save(new FriendChange.Befriended(new Friendship(FriendPair.of(alice, bob), SENT))));
      await(
          store.save(new FriendChange.Befriended(new Friendship(FriendPair.of(bob, carol), SENT))));
      await(store.save(new FriendChange.Requested(new FriendRequest(carol, alice, SENT))));
      await(store.save(new FriendChange.Requested(new FriendRequest(alice, carol, SENT))));
      await(store.saveSettings(alice, new FriendSettings(false, true)));
      await(store.saveSettings(carol, new FriendSettings(false, true)));

      await(new JooqPlayerReset(db).reset(alice));

      var loaded = await(store.loadAll());
      assertThat(loaded.friendships())
          .containsExactly(new Friendship(FriendPair.of(bob, carol), SENT));
      assertThat(loaded.requests()).isEmpty();
      assertThat(loaded.settings()).containsOnlyKeys(carol);
    }
  }

  private StormDatabase open() {
    var db = StormDatabase.open(directory.resolve("friends.db"));
    db.migrate("friends", getClass().getClassLoader());
    return db;
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }
}
