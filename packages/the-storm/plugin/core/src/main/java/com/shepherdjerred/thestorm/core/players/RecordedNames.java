package com.shepherdjerred.thestorm.core.players;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/**
 * The player names one store has kept, for readers that need a name for a player they only know by
 * id. Futures complete off the main thread.
 */
public interface RecordedNames {

  /** One stored name, and when it was last written if the store records that. */
  record RecordedName(UUID player, String name, @Nullable Instant recordedAt) {}

  /** Every name this store holds, in no particular order. Names may be blank. */
  CompletableFuture<List<RecordedName>> recordedNames();
}
