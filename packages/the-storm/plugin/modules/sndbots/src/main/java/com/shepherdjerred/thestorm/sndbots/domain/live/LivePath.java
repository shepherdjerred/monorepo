package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;

/**
 * What a search found.
 *
 * @param outcome whether the steps reach the goal
 * @param steps the way, not counting where the body already is; empty if it is there or has no way
 * @param cost what the search weighed the steps at: their ticks and every toll the caller set
 * @param effort what it took to find
 */
public record LivePath(Outcome outcome, List<Step> steps, double cost, Effort effort) {
  public enum Outcome {
    /** The steps end at the goal. */
    COMPLETE,
    /** The steps make real progress but stop short. */
    PARTIAL,
    /** There is nowhere worth going. */
    NONE
  }

  /**
   * What a search took.
   *
   * @param expanded positions whose steps were worked out
   * @param shutIn whether everywhere the body can get to was looked at, so that a larger budget
   *     would find no more: only digging, building or a change to the blocks would
   * @param lessons what the next search from near here should know, if this one stopped short
   */
  public record Effort(int expanded, boolean shutIn, Lessons lessons) {
    Effort(int expanded, boolean shutIn) {
      this(expanded, shutIn, Lessons.NONE);
    }
  }

  public LivePath {
    steps = List.copyOf(steps);
  }

  public boolean complete() {
    return outcome == Outcome.COMPLETE;
  }

  /** How long the steps take. */
  public double ticks() {
    return steps.stream().mapToDouble(Step::ticks).sum();
  }

  public boolean labours() {
    return steps.stream().anyMatch(step -> !step.labour().isEmpty());
  }

  public List<Waypoint> waypoints() {
    return steps.stream().map(Step::waypoint).toList();
  }
}
