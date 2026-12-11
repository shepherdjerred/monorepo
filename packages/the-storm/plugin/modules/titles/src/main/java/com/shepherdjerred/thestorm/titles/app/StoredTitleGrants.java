package com.shepherdjerred.thestorm.titles.app;

import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleDefinition;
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
    if (!catalog.grantable(titleId)) {
      throw new IllegalArgumentException(
          "\"" + titleId + "\" is not a granted title in titles.yml");
    }
    if (note.isBlank()) {
      throw new IllegalArgumentException("a title grant needs a note");
    }
    var definition = catalog.byId(titleId).orElseThrow();
    return store
        .grant(player, definition.id(), note, time.instant())
        .thenApply(added -> {
          if (added) {
            newlyGranted.accept(player, definition);
          }
          return added;
        });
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
