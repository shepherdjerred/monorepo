package com.shepherdjerred.thestorm.returning.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.towns.app.HeritageRead;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;

/** In-memory mail, towns and flags for the welcome back. */
final class WelcomeFakes {

  private WelcomeFakes() {}

  /** Records posted letters; a test can make the next posts fail with a refusal. */
  static final class PostedLetters implements Letters {
    final List<Letter> posted = new CopyOnWriteArrayList<>();
    final AtomicReference<Optional<String>> refusal = new AtomicReference<>(Optional.empty());

    @Override
    public CompletableFuture<Result<UUID, String>> send(Letter letter, Limits limits) {
      throw new AssertionError("the welcome posts, it never sends");
    }

    @Override
    public CompletableFuture<Result<Delivery, String>> sendMany(
        List<Letter> letters, Limits limits) {
      throw new AssertionError("the welcome posts, it never sends");
    }

    @Override
    public CompletableFuture<Result<UUID, String>> post(Letter letter, Limits limits) {
      var refused = refusal.get();
      if (refused.isPresent()) {
        return CompletableFuture.supplyAsync(() -> Result.err(refused.orElseThrow()));
      }
      return CompletableFuture.supplyAsync(() -> {
        if (posted.stream().noneMatch(existing -> existing.id().equals(letter.id()))) {
          posted.add(letter);
        }
        return Result.ok(letter.id());
      });
    }

    @Override
    public CompletableFuture<List<Letter>> inbox(UUID recipient) {
      return CompletableFuture.completedFuture(
          posted.stream().filter(letter -> letter.recipient().equals(recipient)).toList());
    }

    @Override
    public CompletableFuture<Optional<Letter>> find(UUID recipient, UUID letter) {
      throw new AssertionError("unused");
    }

    @Override
    public CompletableFuture<Optional<Letter>> read(UUID recipient, UUID letter, Instant at) {
      throw new AssertionError("unused");
    }

    @Override
    public CompletableFuture<Boolean> delete(UUID recipient, UUID letter) {
      throw new AssertionError("unused");
    }
  }

  /** Towns a test assigns to players; everyone else has none. */
  static final class Towns implements HeritageRead {
    final Map<UUID, PlayerTowns> towns = new ConcurrentHashMap<>();

    @Override
    public PlayerTowns townsOf(UUID player) {
      return towns.getOrDefault(player, new PlayerTowns(List.of(), List.of()));
    }
  }
}
