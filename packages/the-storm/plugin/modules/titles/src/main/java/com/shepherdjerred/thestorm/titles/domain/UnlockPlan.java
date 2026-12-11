package com.shepherdjerred.thestorm.titles.domain;

import java.util.List;

/**
 * Titles to record after one unlock check.
 *
 * @param titles newly held titles, in catalog order
 * @param announce whether they were just earned and the player is told; otherwise they are recorded
 *     quietly as backfilled
 */
public record UnlockPlan(List<TitleDefinition> titles, boolean announce) {

  public UnlockPlan {
    titles = List.copyOf(titles);
  }

  /** Whether the check found nothing new. */
  public boolean isEmpty() {
    return titles.isEmpty();
  }
}
