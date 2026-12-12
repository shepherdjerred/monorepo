package com.shepherdjerred.thestorm.titles.domain;

import java.time.Instant;

/**
 * When a player first held a title.
 *
 * @param unlockedAt when the title was earned, or when it was observed if the date is unknown
 * @param backfilled whether {@code unlockedAt} is an observation and the earn date is unknown
 */
public record TitleUnlock(
    Instant unlockedAt, boolean backfilled, @org.jspecify.annotations.Nullable String displayName) {
  public TitleUnlock(Instant unlockedAt, boolean backfilled) {
    this(unlockedAt, backfilled, null);
  }
}
