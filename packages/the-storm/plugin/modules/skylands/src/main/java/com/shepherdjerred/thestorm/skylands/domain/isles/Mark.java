package com.shepherdjerred.thestorm.skylands.domain.isles;

/**
 * A named cell of a structure: one its author named for an event, or a container.
 *
 * @param site the structure
 * @param part which of its pieces, in the order they are drawn, which is upward in a tower
 * @param name {@code vault}, {@code chest} and {@code barrel} for containers
 */
public record Mark(Who site, int part, String name, Spot at) {
  /**
   * Which structure.
   *
   * @param nth counts the structures of one kind, from 1, in the order of the plan
   */
  public record Who(Kind kind, int nth) {
    /** {@code storm-spire-2}. */
    public String id() {
      return kind.slug() + "-" + nth;
    }
  }
}
