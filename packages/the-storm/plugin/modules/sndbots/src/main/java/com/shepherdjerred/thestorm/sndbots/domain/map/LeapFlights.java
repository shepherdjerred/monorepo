package com.shepherdjerred.thestorm.sndbots.domain.map;

/** Says which sprint leaps a body can fly. */
interface LeapFlights {

  /** Whether the ground behind a cell may be there to run up on, whichever leap then follows. */
  boolean runUp(int direction, int fromX, int fromY, int fromZ);

  /** Ticks to fly a leap from the cell last asked about, or 0 if it cannot be flown. */
  int duration(int direction, int span, int descent);
}
