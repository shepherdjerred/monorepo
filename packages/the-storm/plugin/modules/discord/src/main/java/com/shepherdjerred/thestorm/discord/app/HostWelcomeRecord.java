package com.shepherdjerred.thestorm.discord.app;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** Stored first-session welcome and watch-window state for one player. */
public record HostWelcomeRecord(
    UUID player,
    String playerName,
    Instant firstSeen,
    Optional<Instant> welcomedAt,
    Optional<String> welcomeText,
    Instant watchUntil) {}
