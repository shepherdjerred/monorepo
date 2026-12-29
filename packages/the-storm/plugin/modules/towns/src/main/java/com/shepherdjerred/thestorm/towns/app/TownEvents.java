package com.shepherdjerred.thestorm.towns.app;

import java.util.UUID;

/**
 * Told when towns change in memory, for views such as the web map. Called on the main thread right
 * after each change is applied; a failed save is followed by {@link #reloaded()}.
 */
public interface TownEvents {

  /** Nobody listens. */
  TownEvents NONE =
      new TownEvents() {
        @Override
        public void landChanged(UUID townId) {
          // Nothing to update.
        }

        @Override
        public void removed(UUID townId) {
          // Nothing to update.
        }

        @Override
        public void reloaded() {
          // Nothing to update.
        }
      };

  /** The town's claims or name changed. */
  void landChanged(UUID townId);

  /** A durable change to one player's land access. */
  default void landAccessChanged(LandReceipt receipt) {}

  enum Decision {
    TOWN_RULES,
    HOME_ZONE,
    OUTPOST
  }

  /** A completed land decision for the current mayor and Stewards. */
  default void leadershipChanged(UUID town, UUID actor, Decision decision) {}

  /** A committed membership or leadership change. */
  default void nationChanged(
      com.shepherdjerred.thestorm.towns.domain.town.LandEdit.Diplomacy edit) {}

  /** The town was deleted. */
  void removed(UUID townId);

  /** Every town was reloaded from storage after a failed save. */
  void reloaded();
}
