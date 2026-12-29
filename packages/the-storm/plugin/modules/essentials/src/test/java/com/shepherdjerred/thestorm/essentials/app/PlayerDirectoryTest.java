package com.shepherdjerred.thestorm.essentials.app;

import static java.util.concurrent.CompletableFuture.completedFuture;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

final class PlayerDirectoryTest {
  private static final UUID ALICE = UUID.randomUUID();
  private static final UUID BOB = UUID.randomUUID();

  @Test
  void thePlayerDirectoryFindsNamesIgnoringCaseAndFollowsRenames() {
    var saved = new ArrayList<PlayerStore.KnownPlayer>();
    var store =
        new PlayerStore() {
          @Override
          public CompletableFuture<Boolean> recordJoin(
              KnownPlayer player, Optional<String> starterKit) {
            var first = saved.stream().noneMatch(p -> p.uuid().equals(player.uuid()));
            saved.add(player);
            return completedFuture(first);
          }

          @Override
          public CompletableFuture<List<KnownPlayer>> all() {
            return completedFuture(List.of(new KnownPlayer(ALICE, "Alice", Instant.EPOCH)));
          }
        };
    var directory =
        PlayerDirectory.load(
            store, name -> "Scout".equalsIgnoreCase(name) ? Optional.of(ALICE) : Optional.empty());

    assertThat(directory.find("alice").map(PlayerStore.KnownPlayer::uuid)).contains(ALICE);
    assertThat(
            directory
                .joined(
                    new PlayerStore.KnownPlayer(ALICE, "Alyce", Instant.EPOCH.plusSeconds(1)),
                    Optional.empty())
                .join())
        .isTrue();
    assertThat(directory.find("Alice")).isEmpty();
    assertThat(directory.find("ALYCE").map(PlayerStore.KnownPlayer::uuid)).contains(ALICE);
    assertThat(directory.name(ALICE)).contains("Alyce");
    assertThat(directory.find("scout").map(PlayerStore.KnownPlayer::name)).contains("Alyce");
    assertThat(directory.find(ALICE.toString()).map(PlayerStore.KnownPlayer::name))
        .contains("Alyce");
    assertThat(directory.names()).containsExactly("Alyce");
  }

  @Test
  void theNewestHolderOfANameWins() {
    var store =
        new PlayerStore() {
          @Override
          public CompletableFuture<Boolean> recordJoin(
              KnownPlayer player, Optional<String> starterKit) {
            return completedFuture(false);
          }

          @Override
          public CompletableFuture<List<KnownPlayer>> all() {
            return completedFuture(
                List.of(
                    new KnownPlayer(BOB, "Steve", Instant.EPOCH.plusSeconds(10)),
                    new KnownPlayer(ALICE, "Steve", Instant.EPOCH)));
          }
        };

    var directory = PlayerDirectory.load(store, _ -> Optional.of(ALICE));
    assertThat(directory.find("steve").map(PlayerStore.KnownPlayer::uuid)).contains(BOB);
  }
}
