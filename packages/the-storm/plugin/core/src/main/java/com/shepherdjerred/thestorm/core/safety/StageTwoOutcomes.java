package com.shepherdjerred.thestorm.core.safety;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import java.util.List;

/**
 * Counts delivered-chat Stage-2 screening outcomes by {@code decision} and {@code category}, or
 * {@code unavailable}/{@code none} when the screen could not answer. Both labels come from the
 * moderation contract's fixed choices, never from player text.
 */
public final class StageTwoOutcomes {
  public static final String METRIC = "thestorm_safety_stage_two_total";

  private StageTwoOutcomes() {}

  /** The outcome counter, registered in {@code metrics} on first use. */
  public static GameMetrics.Counter counter(GameMetrics metrics) {
    return metrics.counter(
        METRIC,
        "Delivered-chat Stage-2 moderation outcomes by decision and category.",
        List.of("decision", "category"));
  }
}
