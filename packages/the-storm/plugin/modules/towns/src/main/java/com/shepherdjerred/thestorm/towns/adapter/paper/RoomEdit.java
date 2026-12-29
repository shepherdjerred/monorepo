package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** Exactly one permission change, carried unchanged from choosing a room through confirmation. */
sealed interface RoomEdit permits LockInvitation, RoomEdit.Group {
  String description();

  Lock change(Lock lock, Optional<Instant> until);

  default boolean eligible(TownsState towns, Lock lock) {
    return true;
  }

  enum Setting {
    FRIENDS,
    TOWN,
    MOVE
  }

  record Group(Setting setting, boolean on, Optional<UUID> town) implements RoomEdit {
    String label() {
      var label =
          switch (setting) {
            case FRIENDS -> TownsCopy.workshopFriends();
            case TOWN -> TownsCopy.workshopTown();
            case MOVE -> TownsCopy.workshopMovers();
          };
      return LockPanels.state(label, on);
    }

    @Override
    public String description() {
      String extra =
          switch (setting) {
            case FRIENDS -> on ? TownsCopy.workshopFuture() : TownsCopy.workshopOtherAccess();
            case TOWN -> on ? TownsCopy.workshopOpenGroup() : TownsCopy.workshopOtherAccess();
            case MOVE -> on ? TownsCopy.workshopSpill() : TownsCopy.workshopMoveNote();
          };
      return label() + "\n" + extra;
    }

    @Override
    public boolean eligible(TownsState towns, Lock lock) {
      if (setting == Setting.FRIENDS) return true;
      if (town.isEmpty() || !town.equals(towns.townIdOf(lock.owner()))) return false;
      var current = lock.sharing().groups().town();
      if (current.isPresent() && !current.equals(town)) return false;
      if (setting == Setting.TOWN) return !on || !LockPlacement.personal(towns, lock);
      return town.filter(lock::sharedWith).isPresent()
          && (!on
              || lock.blocks().stream()
                  .allMatch(block ->
                      towns
                          .claimAt(block.chunk())
                          .filter(claim ->
                              town.filter(claim.townId()::equals).isPresent()
                                  && claim.resident().isEmpty())
                          .isPresent()));
    }

    @Override
    public Lock change(Lock lock, Optional<Instant> until) {
      var groups = lock.sharing().groups();
      return switch (setting) {
        case FRIENDS -> lock.withOptions(lock.options().withFriends(on));
        case TOWN ->
            lock.withOptions(lock.options().withShared(on))
                .withSharing(
                    lock.sharing()
                        .town(
                            on ? town : Optional.empty(),
                            on && lock.options().sharedWithTown() && groups.townMove()));
        case MOVE -> lock.withSharing(lock.sharing().town(groups.town(), on));
      };
    }
  }
}
