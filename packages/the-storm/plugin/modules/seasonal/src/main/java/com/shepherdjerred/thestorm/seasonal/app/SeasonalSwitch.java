package com.shepherdjerred.thestorm.seasonal.app;

/** The seasonal-events kill switch, as last evaluated. Safe from any thread. */
@FunctionalInterface
public interface SeasonalSwitch {

  /** Whether seasonal events run. */
  boolean live();
}
