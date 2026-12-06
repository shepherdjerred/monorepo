package com.shepherdjerred.thestorm.skills.domain;

import java.time.Instant;
import org.jspecify.annotations.Nullable;

/** Persistent record of an awarded skill milestone and when its reward was claimed. */
public record MilestoneClaim(String milestoneKey, Instant awardedAt, @Nullable Instant claimedAt) {

  public MilestoneClaim {
    if (milestoneKey.isBlank()) {
      throw new IllegalArgumentException("milestoneKey must not be blank");
    }
  }

  public boolean isClaimed() {
    return claimedAt != null;
  }
}
