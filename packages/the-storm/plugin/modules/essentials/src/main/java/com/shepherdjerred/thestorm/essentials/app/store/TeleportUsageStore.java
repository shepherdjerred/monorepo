package com.shepherdjerred.thestorm.essentials.app.store;

import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportUsage;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Per-command cooldowns, recent paid arrivals and daily free spawns, confirmed idempotently. */
public interface TeleportUsageStore {
  /** A successful arrival. Repeating {@code operation} does not move the cooldown. */
  record Confirmation(
      UUID player,
      UUID operation,
      TeleportKind kind,
      Instant cooldownUntil,
      Optional<Instant> paidArrival,
      Optional<LocalDate> freeSpawnDay) {}

  CompletableFuture<Optional<TeleportUsage>> find(
      UUID player, int paidHistoryLimit, LocalDate freeSpawnDay);

  /** Record the cooldown and any paid or daily-free arrival, and clear the charge atomically. */
  CompletableFuture<Void> confirm(Confirmation confirmation);
}
