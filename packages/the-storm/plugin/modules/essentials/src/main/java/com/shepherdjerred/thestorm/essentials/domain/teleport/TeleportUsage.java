package com.shepherdjerred.thestorm.essentials.domain.teleport;

import java.time.Instant;
import java.time.LocalDate;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Per-kind cooldowns, recent paid arrivals (most recent first), and daily free spawn counts. */
public record TeleportUsage(
    Map<TeleportKind, Instant> cooldownUntil,
    List<Instant> paidArrivals,
    Map<LocalDate, Integer> freeSpawnsByDay) {
  public static final TeleportUsage EMPTY = new TeleportUsage(Map.of(), List.of(), Map.of());

  public TeleportUsage(Map<TeleportKind, Instant> cooldownUntil, List<Instant> paidArrivals) {
    this(cooldownUntil, paidArrivals, Map.of());
  }

  public TeleportUsage {
    cooldownUntil = Map.copyOf(cooldownUntil);
    paidArrivals = List.copyOf(paidArrivals);
    freeSpawnsByDay = Map.copyOf(freeSpawnsByDay);
    if (freeSpawnsByDay.values().stream().anyMatch(count -> count < 0)) {
      throw new IllegalArgumentException("free spawn counts must not be negative");
    }
  }

  public Instant until(TeleportKind kind) {
    return cooldownUntil.getOrDefault(kind, Instant.EPOCH);
  }

  public int freeSpawnsOn(LocalDate day) {
    return freeSpawnsByDay.getOrDefault(day, 0);
  }

  /** Keeps the later of the stored cooldown and {@code until}. */
  public TeleportUsage with(TeleportKind kind, Instant until) {
    var next = new EnumMap<TeleportKind, Instant>(TeleportKind.class);
    next.putAll(cooldownUntil);
    var existing = next.get(kind);
    if (existing == null || until.isAfter(existing)) {
      next.put(kind, until);
    }
    return new TeleportUsage(next, paidArrivals, freeSpawnsByDay);
  }

  /** Records one daily free {@code /spawn} arrival on {@code day}. */
  public TeleportUsage withFreeSpawnOn(LocalDate day) {
    var next = new HashMap<>(freeSpawnsByDay);
    next.merge(day, 1, Integer::sum);
    return new TeleportUsage(cooldownUntil, paidArrivals, next);
  }
}
