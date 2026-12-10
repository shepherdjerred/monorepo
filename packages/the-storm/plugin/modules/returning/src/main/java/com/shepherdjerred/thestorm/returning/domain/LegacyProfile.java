package com.shepherdjerred.thestorm.returning.domain;

import java.util.Optional;
import java.util.UUID;

/**
 * A player the published world archives show on The Storm before its 2026 revival.
 *
 * @param uuid the player's Minecraft account
 * @param name the newest name an archive recorded for them
 * @param firstArchive the oldest published archive that holds their player file
 * @param forumName their old forum name, when the forum recovery evidence ties one to them
 */
public record LegacyProfile(
    UUID uuid, String name, String firstArchive, Optional<String> forumName) {}
