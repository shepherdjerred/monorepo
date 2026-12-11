package com.shepherdjerred.thestorm.core.players;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.function.Supplier;
import org.bukkit.Server;

/**
 * The {@link PlayerNames} over the server's online players, the {@link PlayerDirectory}, and chat's
 * {@link Nicknames}. Safe to call from any thread. Every future completes on the main thread, and
 * directory reads stay off it.
 */
public final class PaperPlayerNames implements PlayerNames {

  private final Server server;
  private final PlayerDirectory directory;
  private final Supplier<Optional<Nicknames>> nicknames;
  private final Executor mainThread;

  public PaperPlayerNames(
      Server server,
      PlayerDirectory directory,
      Supplier<Optional<Nicknames>> nicknames,
      Executor mainThread) {
    this.server = server;
    this.directory = directory;
    this.nicknames = nicknames;
    this.mainThread = mainThread;
  }

  @Override
  public CompletableFuture<Map<UUID, String>> displayNames(Collection<UUID> players) {
    return onMain(() -> resolve(players, true));
  }

  @Override
  public CompletableFuture<Map<UUID, String>> accountNames(Collection<UUID> players) {
    return onMain(() -> resolve(players, false));
  }

  private CompletableFuture<Map<UUID, String>> onMain(
      Supplier<CompletableFuture<Map<UUID, String>>> work) {
    if (server.isPrimaryThread()) {
      return work.get();
    }
    return CompletableFuture.completedFuture(null)
        .thenComposeAsync(ignored -> work.get(), mainThread);
  }

  /** Runs on the main thread: online players answer at once, the rest from the directory. */
  private CompletableFuture<Map<UUID, String>> resolve(
      Collection<UUID> players, boolean withNickname) {
    var ids = new LinkedHashSet<>(players);
    var online = new LinkedHashMap<UUID, String>();
    var lookups = new ArrayList<CompletableFuture<Optional<KnownPlayer>>>();
    for (var id : ids) {
      var player = server.getPlayer(id);
      if (player != null) {
        online.put(id, player.getName());
      } else {
        lookups.add(directory.byId(id));
      }
    }
    if (lookups.isEmpty()) {
      return CompletableFuture.completedFuture(named(ids, online, withNickname));
    }
    return CompletableFuture.allOf(lookups.toArray(CompletableFuture[]::new))
        .handleAsync(
            (done, failure) -> {
              if (failure != null) {
                throw new CompletionException(failure);
              }
              var accounts = new LinkedHashMap<>(online);
              for (var lookup : lookups) {
                lookup.resultNow().ifPresent(known -> accounts.put(known.uuid(), known.lastName()));
              }
              return named(ids, accounts, withNickname);
            },
            mainThread);
  }

  private Map<UUID, String> named(
      Collection<UUID> ids, Map<UUID, String> accounts, boolean withNickname) {
    var chat = withNickname ? nicknames.get() : Optional.<Nicknames>empty();
    var names = new LinkedHashMap<UUID, String>();
    for (var id : ids) {
      var account = accounts.get(id);
      if (account == null || account.isBlank()) {
        names.put(id, PlayerNames.UNKNOWN);
        continue;
      }
      names.put(id, chat.map(known -> known.display(id, account)).orElse(account));
    }
    return Collections.unmodifiableMap(names);
  }
}
