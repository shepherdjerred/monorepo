package com.shepherdjerred.thestorm.essentials.app;

import com.shepherdjerred.thestorm.core.players.PlayerIdText;
import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore;
import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore.KnownPlayer;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

/**
 * Last-known names of every player who has joined, in memory, so commands can name offline players
 * without asking Mojang or Paper's user cache on the main thread. Loaded at startup and updated on
 * every join.
 */
public final class PlayerDirectory {

  private final PlayerStore store;
  private final Function<String, Optional<UUID>> nicknameOwner;
  private final Map<UUID, KnownPlayer> byId = new ConcurrentHashMap<>();
  private final Map<String, KnownPlayer> byName = new ConcurrentHashMap<>();
  private final CompletableFuture<Void> loaded;

  private PlayerDirectory(PlayerStore store, Function<String, Optional<UUID>> nicknameOwner) {
    this.store = store;
    this.nicknameOwner = nicknameOwner;
    this.loaded = store.all().thenAccept(players -> players.forEach(this::remember));
  }

  /** Starts loading every known player from {@code store}. */
  public static PlayerDirectory load(
      PlayerStore store, Function<String, Optional<UUID>> nicknameOwner) {
    return new PlayerDirectory(store, nicknameOwner);
  }

  /** Completes once every known player has loaded. */
  public CompletableFuture<Void> loaded() {
    return loaded;
  }

  /**
   * Records a join after loading completes. Completes with true on the player's first join since
   * essentials started tracking.
   */
  public CompletableFuture<Boolean> joined(KnownPlayer player, Optional<String> starterKit) {
    return loaded.thenCompose(ready -> {
      remember(player);
      return store.recordJoin(player, starterKit);
    });
  }

  /** The most recent account name wins over a nickname, including for offline players. */
  public Optional<KnownPlayer> find(String name) {
    return Optional.ofNullable(byName.get(name.toLowerCase(Locale.ROOT)))
        .or(() -> PlayerIdText.parse(name).or(() -> nicknameOwner.apply(name)).map(byId::get));
  }

  /** The last-known name of {@code player}. */
  public Optional<String> name(UUID player) {
    return Optional.ofNullable(byId.get(player)).map(KnownPlayer::name);
  }

  /** Every known name, for command suggestions. */
  public List<String> names() {
    return byId.values().stream().map(KnownPlayer::name).sorted().toList();
  }

  /** Evicts a reset account so its next join is treated as its first. */
  public void forget(UUID player) {
    var previous = byId.remove(player);
    if (previous != null) {
      byName.remove(previous.name().toLowerCase(Locale.ROOT), previous);
    }
  }

  private void remember(KnownPlayer player) {
    var previous = byId.put(player.uuid(), player);
    if (previous != null) {
      byName.remove(previous.name().toLowerCase(Locale.ROOT), previous);
    }
    byName.merge(
        player.name().toLowerCase(Locale.ROOT),
        player,
        (old, next) -> next.lastSeen().isBefore(old.lastSeen()) ? old : next);
  }
}
