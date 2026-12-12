package com.shepherdjerred.thestorm.mobs.app;

import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Durable active playtime for wilderness mob spawning. */
public interface MobProgressionTimeStore {
  CompletableFuture<Map<UUID, Long>> load();

  CompletableFuture<Void> save(UUID player, long activeMillis);

  CompletableFuture<Void> reset(UUID player);
}
