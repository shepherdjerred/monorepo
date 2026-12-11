package com.shepherdjerred.thestorm.core.players;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

/** Online name, then the directory, then "Unknown player"; nicknames only for display names. */
final class PaperPlayerNamesTest {

  private static final UUID OFFLINE = UUID.fromString("28d6b267-768f-44b0-aa4b-d4a928f1be5e");
  private static final UUID STRANGER = UUID.fromString("5b33745d-2267-4c04-863b-c9d834018bfd");

  private final ConcurrentLinkedQueue<Runnable> mainQueue = new ConcurrentLinkedQueue<>();
  private final Executor main = mainQueue::add;
  private ServerMock server;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void onlinePlayersAnswerAtOnceOnTheMainThread() {
    var online = server.addPlayer("Steve");
    var names = names(Map.of(), Optional.empty());

    var found = names.displayName(online.getUniqueId());

    assertThat(found).isCompletedWithValue("Steve");
    assertThat(mainQueue).isEmpty();
  }

  @Test
  void offlinePlayersComeFromTheDirectoryAndUnknownIdsAreNeverShown() {
    var online = server.addPlayer("Steve");
    var names = names(Map.of(OFFLINE, "Alex"), Optional.empty());

    var found = names.accountNames(List.of(STRANGER, online.getUniqueId(), OFFLINE));
    drain();

    assertThat(found.join())
        .containsExactly(
            Map.entry(STRANGER, PlayerNames.UNKNOWN),
            Map.entry(online.getUniqueId(), "Steve"),
            Map.entry(OFFLINE, "Alex"));
    assertThat(found.join().values())
        .noneMatch(name -> name.contains(STRANGER.toString().substring(0, 8)));
  }

  @Test
  void displayNamesShowTheChatNicknameAndAccountNamesDoNot() {
    Nicknames kawaii =
        new Nicknames() {
          @Override
          public Optional<UUID> named(String nickname) {
            return Optional.empty();
          }

          @Override
          public String display(UUID player, String accountName) {
            return player.equals(OFFLINE) ? "kawaii" : accountName;
          }
        };
    var names = names(Map.of(OFFLINE, "Alex"), Optional.of(kawaii));

    var display = names.displayName(OFFLINE);
    var account = names.accountName(OFFLINE);
    var unknown = names.displayName(STRANGER);
    drain();

    assertThat(display.join()).isEqualTo("kawaii");
    assertThat(account.join()).isEqualTo("Alex");
    assertThat(unknown.join()).isEqualTo(PlayerNames.UNKNOWN);
  }

  @Test
  void offMainThreadCallsHopToTheMainThreadFirst() throws Exception {
    var online = server.addPlayer("Steve");
    var names = names(Map.of(), Optional.empty());

    var lookup = new AtomicReference<CompletableFuture<String>>();
    CompletableFuture.runAsync(() -> lookup.set(names.displayName(online.getUniqueId())))
        .get(10, TimeUnit.SECONDS);
    var found = requireNonNull(lookup.get());
    assertThat(found).isNotDone();
    drain();

    assertThat(found.join()).isEqualTo("Steve");
  }

  @Test
  void aFailedDirectoryReadFailsTheLookupInsteadOfGuessing() {
    var names =
        new PaperPlayerNames(
            server,
            new PlayerDirectory() {
              @Override
              public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
                return CompletableFuture.completedFuture(Optional.empty());
              }

              @Override
              public CompletableFuture<Optional<KnownPlayer>> byId(UUID uuid) {
                return CompletableFuture.failedFuture(new IllegalStateException("db down"));
              }
            },
            Optional::empty,
            main);

    var found = names.displayName(OFFLINE);
    drain();

    assertThatThrownBy(found::get)
        .isInstanceOf(ExecutionException.class)
        .hasRootCauseMessage("db down");
  }

  private PlayerNames names(Map<UUID, String> known, Optional<Nicknames> nicknames) {
    return new PaperPlayerNames(server, directory(known), () -> nicknames, main);
  }

  private void drain() {
    for (var task = mainQueue.poll(); task != null; task = mainQueue.poll()) {
      task.run();
    }
  }

  private static PlayerDirectory directory(Map<UUID, String> known) {
    return new PlayerDirectory() {
      @Override
      public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
        return CompletableFuture.completedFuture(Optional.empty());
      }

      @Override
      public CompletableFuture<Optional<KnownPlayer>> byId(UUID uuid) {
        return CompletableFuture.completedFuture(
            Optional.ofNullable(known.get(uuid))
                .map(name -> new KnownPlayer(uuid, name, Instant.EPOCH)));
      }
    };
  }
}
