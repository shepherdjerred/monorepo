package com.shepherdjerred.thestorm.towns.domain.pvp;

import java.time.Instant;

/**
 * A player's explicit PvP preference and the time it last changed.
 *
 * @param on whether they fight other players
 * @param changedAt when they last changed it
 */
public record PvpSetting(boolean on, Instant changedAt) {}
