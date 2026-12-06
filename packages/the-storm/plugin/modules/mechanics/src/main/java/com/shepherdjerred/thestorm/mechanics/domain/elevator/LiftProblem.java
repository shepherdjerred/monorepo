package com.shepherdjerred.thestorm.mechanics.domain.elevator;

import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;

/** Why a lift cannot move a player. Each explains itself. */
public sealed interface LiftProblem {

  String message();

  /** A {@code [Lift]} sign is only a floor to arrive at. */
  record FloorOnly() implements LiftProblem {
    @Override
    public String message() {
      return MechanicsCopy.elevatorFloorOnly();
    }
  }

  /**
   * No lift sign in the column within reach.
   *
   * @param up whether the search went up
   * @param maxDistance how far it looked
   */
  record NoFloor(boolean up, int maxDistance) implements LiftProblem {
    @Override
    public String message() {
      var direction =
          up ? MechanicsCopy.elevatorDirectionAbove() : MechanicsCopy.elevatorDirectionBelow();
      return MechanicsCopy.elevatorNoFloor(direction, maxDistance);
    }
  }

  /**
   * The next floor has nowhere safe to stand.
   *
   * @param signY the height of that floor's sign
   */
  record UnsafeLanding(int signY) implements LiftProblem {
    @Override
    public String message() {
      return MechanicsCopy.elevatorUnsafeLanding(signY);
    }
  }
}
