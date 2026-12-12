package com.shepherdjerred.thestorm.titles.app;

import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.time.InstantSource;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;

/** {@link TitleGrants} kept in the {@link TitleStore}. */
public final class StoredTitleGrants implements TitleGrants {

  private final TitleCatalog catalog;
  private final TitleStore store;
  private final InstantSource time;
  private final BiConsumer<UUID, TitleDefinition> newlyGranted;

  /**
   * Creates a grant service for the configured title catalog.
   *
   * @param newlyGranted told, off the main thread, about each grant that was new
   */
  public StoredTitleGrants(
      TitleCatalog catalog,
      TitleStore store,
      InstantSource time,
      BiConsumer<UUID, TitleDefinition> newlyGranted) {
    this.catalog = catalog;
    this.store = store;
    this.time = time;
    this.newlyGranted = newlyGranted;
  }

  @Override
  public CompletableFuture<Boolean> grant(UUID player, String titleId, String note) {
    if (note.isBlank()) {
      throw new IllegalArgumentException("a title grant needs a note");
    }
    var definition = requireGrantable(titleId);
    return store
        .grant(player, definition.id(), note, new TitleUnlock(time.instant(), false))
        .thenApply(added -> {
          if (added) {
            newlyGranted.accept(player, definition);
          }
          return added;
        });
  }

  /** Quietly preserves a quest title formerly granted through LuckPerms. */
  public CompletableFuture<Boolean> importLegacy(UUID player, String titleId) {
    var definition = requireGrantable(titleId);
    return store.grant(
        player, definition.id(), "legacy:luckperms", new TitleUnlock(time.instant(), true));
  }

  private TitleDefinition requireGrantable(String titleId) {
    if (!catalog.grantable(titleId)) {
      throw new IllegalArgumentException(
          "\"" + titleId + "\" is not a granted title in titles.yml");
    }
    return catalog.byId(titleId).orElseThrow();
  }

  @Override
  public CompletableFuture<Set<String>> granted(UUID player) {
    return store.granted(player);
  }

  @Override
  public boolean grantable(String titleId) {
    return catalog.grantable(titleId);
  }
}
