package com.shepherdjerred.thestorm.sndbots.domain.map;

/** What a caller reckons of the steps themselves, to spare questions whose answer is no use. */
public interface Reckoning {

  /** For a caller that wants every step. */
  Reckoning EVERYTHING =
      new Reckoning() {
        @Override
        public float onFoot(int toX, int toY, int toZ, float ticks) {
          return Float.POSITIVE_INFINITY;
        }

        @Override
        public float leapPreparation() {
          return 0;
        }

        @Override
        public boolean beaten(int toX, int toY, int toZ, float ticks) {
          return false;
        }
      };

  /** What entering a cell costs on foot, tolls included. */
  float onFoot(int toX, int toY, int toZ, float ticks);

  /** What a leap costs over the ticks it is in the air. Never too much. */
  float leapPreparation();

  /** Whether the cell is already got to for no more than {@code ticks} from here. */
  boolean beaten(int toX, int toY, int toZ, float ticks);
}
