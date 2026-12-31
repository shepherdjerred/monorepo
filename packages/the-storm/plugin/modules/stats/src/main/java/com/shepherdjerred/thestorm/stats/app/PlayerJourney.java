package com.shepherdjerred.thestorm.stats.app;

import org.jspecify.annotations.Nullable;

/**
 * Spawn Town departure. Present only for players this server has observed since it began tracking
 * departures; {@code leftSpawnAt} stays null until they are first seen outside Spawn Town.
 */
public record PlayerJourney(@Nullable String leftSpawnAt) {}
