package com.shepherdjerred.thestorm.titles.domain;

import java.time.Instant;

/**
 * When a player first held a title.
 *
 * @param unlockedAt when the unlock was recorded
 * @param backfilled whether the title was already held when first checked, so it was really earned
 *     at or before {@code unlockedAt}
 */
public record TitleUnlock(
    Instant unlockedAt, boolean backfilled, @org.jspecify.annotations.Nullable String displayName) {
  public TitleUnlock(Instant unlockedAt, boolean backfilled) {
    this(unlockedAt, backfilled, null);
  }
}
