package com.shepherdjerred.thestorm.friends.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendProblem;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import com.shepherdjerred.thestorm.friends.domain.FriendsConfig;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

/** Changes apply at once, save behind the book, and a failed save reloads stored state. */
final class FriendServiceTest {

  private static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");

  private final UUID alice = UUID.randomUUID();
  private final UUID bob = UUID.randomUUID();
  private final FakeStore store = new FakeStore();
  private final List<Throwable> reloadFailures = new ArrayList<>();
  private final FriendBook book = new FriendBook();
  private final FriendService service =
      new FriendService(
          book,
          store,
          new FriendService.Dependencies(
              new FriendsConfig(10, 10),
              InstantSource.fixed(NOW),
              Runnable::run,
              reloadFailures::add));

  @Test
  void aChangeAppliesBeforeItIsSaved() {
    var outcome = ok(service.add(alice, bob));

    assertThat(book.requested(alice, bob)).isTrue();
    assertThat(outcome.saved()).isNotDone();
    store.pendingSaves.getFirst().complete(null);
    assertThat(outcome.saved()).isCompleted();
    assertThat(store.saved).containsExactly(outcome.change());
  }

  @Test
  void aFailedSaveReloadsStoredStateAndRefusesChangesMeanwhile() {
    var outcome = ok(service.add(alice, bob));
    store.pendingSaves.getFirst().completeExceptionally(new IllegalStateException("disk full"));

    assertThat(service.reloading()).isTrue();
    assertThat(err(service.accept(bob, alice))).isEqualTo(new FriendProblem.Busy());
    assertThat(service.tpaAuto(bob, true).isOk()).isFalse();

    store.pendingLoad.complete(
        new FriendsSnapshot(List.of(), List.of(), Map.of(bob, new FriendSettings(false, false))));

    assertThat(service.reloading()).isFalse();
    assertThat(book.requested(alice, bob)).as("the unsaved request is gone").isFalse();
    assertThat(book.settings(bob)).isEqualTo(new FriendSettings(false, false));
    assertThat(outcome.saved()).isCompletedExceptionally();
    assertThat(reloadFailures).isEmpty();
  }

  @Test
  void settingsChangeOneSwitchAtATime() {
    assertThat(book.settings(alice)).isEqualTo(FriendSettings.DEFAULT);
    assertThat(book.autoAcceptsTeleportFrom(alice, bob)).isFalse();

    assertThat(service.tpaAuto(alice, true).isOk()).isTrue();
    assertThat(service.notifyOnline(alice, false).isOk()).isTrue();

    assertThat(book.settings(alice)).isEqualTo(new FriendSettings(false, true));
    assertThat(book.autoAcceptsTeleportFrom(alice, bob))
        .as("auto-accept needs a friendship as well as the switch")
        .isFalse();
    ok(service.add(alice, bob));
    ok(service.accept(bob, alice));
    assertThat(book.autoAcceptsTeleportFrom(alice, bob)).isTrue();
    assertThat(book.autoAcceptsTeleportFrom(bob, alice))
        .as("only the target's own switch counts")
        .isFalse();
  }

  private static FriendService.Outcome ok(Result<FriendService.Outcome, FriendProblem> result) {
    return switch (result) {
      case Result.Ok<FriendService.Outcome, FriendProblem>(var value) -> value;
      case Result.Err<FriendService.Outcome, FriendProblem>(var problem) ->
          throw new AssertionError("refused: " + problem);
    };
  }

  private static FriendProblem err(Result<FriendService.Outcome, FriendProblem> result) {
    return switch (result) {
      case Result.Ok<FriendService.Outcome, FriendProblem>(var value) ->
          throw new AssertionError("accepted: " + value);
      case Result.Err<FriendService.Outcome, FriendProblem>(var problem) -> problem;
    };
  }

  /** Saves wait until a test completes them; settings save at once. */
  private static final class FakeStore implements FriendsStore {
    final List<CompletableFuture<Void>> pendingSaves = new ArrayList<>();
    final List<FriendChange> saved = new ArrayList<>();
    final CompletableFuture<FriendsSnapshot> pendingLoad = new CompletableFuture<>();

    @Override
    public CompletableFuture<FriendsSnapshot> loadAll() {
      return pendingLoad;
    }

    @Override
    public CompletableFuture<Void> save(FriendChange change) {
      var write = new CompletableFuture<Void>();
      pendingSaves.add(write);
      return write.thenRun(() -> saved.add(change));
    }

    @Override
    public CompletableFuture<Void> saveSettings(UUID player, FriendSettings settings) {
      return CompletableFuture.completedFuture(null);
    }
  }
}
