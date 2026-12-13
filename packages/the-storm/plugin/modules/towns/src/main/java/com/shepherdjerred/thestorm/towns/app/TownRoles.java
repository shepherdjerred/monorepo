package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Committed player-town membership for the Discord role mirror. */
public interface TownRoles {
  record RoleTown(UUID id, String name, List<UUID> players) {}

  CompletableFuture<List<RoleTown>> rosters();

  Cancellable onChange(Runnable listener);
}
