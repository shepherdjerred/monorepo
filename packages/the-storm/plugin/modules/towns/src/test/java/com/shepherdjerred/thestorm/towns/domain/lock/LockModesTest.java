package com.shepherdjerred.thestorm.towns.domain.lock;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** What a player with no stored preferences has, and how each switch changes them. */
final class LockModesTest {

  private static final UUID TEMPLATE = UUID.fromString("00000000-0000-4000-8000-0000000000aa");

  @Test
  void aPlayerWithNoRowAutoLocksEverythingForTheirTownAndFriendsAndHasNotSeenTheTip() {
    var modes = LockModes.NONE;

    for (var kind : LockModes.Kind.values()) {
      assertThat(modes.autoLocks(kind)).isTrue();
    }
    assertThat(modes.startingOptions()).isEqualTo(Lock.Options.TOWN_AND_FRIENDS);
    assertThat(modes.placementTipShown()).isFalse();
    assertThat(modes.persist()).isFalse();
    assertThat(modes.dropTransfer()).isFalse();
    assertThat(modes.quiet()).isFalse();
  }

  @Test
  void theMasterSwitchStopsEveryKindAndEachKindHasItsOwnSwitch() {
    var master = LockModes.NONE.toggled(LockModes.Mode.AUTO_LOCK, Optional.empty());
    var noDoors = LockModes.NONE.toggled(LockModes.Mode.DOORS, Optional.empty());
    var noFrames = LockModes.NONE.toggled(LockModes.Mode.ENTITIES, Optional.empty());
    var noContainers = LockModes.NONE.toggled(LockModes.Mode.CONTAINERS, Optional.empty());

    for (var kind : LockModes.Kind.values()) {
      assertThat(master.autoLocks(kind)).isFalse();
    }
    assertThat(noDoors.autoLocks(LockModes.Kind.DOOR)).isFalse();
    assertThat(noDoors.autoLocks(LockModes.Kind.CONTAINER)).isTrue();
    assertThat(noDoors.autoLocks(LockModes.Kind.ENTITY)).isTrue();
    assertThat(noFrames.autoLocks(LockModes.Kind.ENTITY)).isFalse();
    assertThat(noFrames.autoLocks(LockModes.Kind.DOOR)).isTrue();
    assertThat(noContainers.autoLocks(LockModes.Kind.CONTAINER)).isFalse();
    assertThat(noContainers.autoLocks(LockModes.Kind.ENTITY)).isTrue();
  }

  @ParameterizedTest
  @EnumSource(LockModes.Mode.class)
  void togglingOneSwitchChangesOnlyThatSwitch(LockModes.Mode mode) {
    var toggled = LockModes.NONE.toggled(mode, Optional.empty());

    for (var other : LockModes.Mode.values()) {
      assertThat(toggled.on(other) != LockModes.NONE.on(other)).isEqualTo(other == mode);
    }
    assertThat(toggled.toggled(mode, Optional.empty())).isEqualTo(LockModes.NONE);
  }

  @Test
  void settingASwitchToWhatItAlreadyIsChangesNothing() {
    assertThat(LockModes.NONE.with(LockModes.Mode.AUTO_LOCK, true, Optional.empty()))
        .isEqualTo(LockModes.NONE);
    assertThat(LockModes.NONE.with(LockModes.Mode.QUIET, false, Optional.empty()))
        .isEqualTo(LockModes.NONE);
    assertThat(LockModes.NONE.with(LockModes.Mode.QUIET, true, Optional.empty()).quiet()).isTrue();
  }

  @Test
  void theStartingOptionsFollowTheTownAndFriendDefaults() {
    var friendsOnly = LockModes.NONE.toggled(LockModes.Mode.DEFAULT_TOWN, Optional.empty());
    var neither = friendsOnly.toggled(LockModes.Mode.DEFAULT_FRIENDS, Optional.empty());

    assertThat(friendsOnly.startingOptions().sharedWithTown()).isFalse();
    assertThat(friendsOnly.startingOptions().sharedWithFriends()).isTrue();
    assertThat(neither.startingOptions()).isEqualTo(Lock.Options.NONE);
  }

  @Test
  void persistKeepsTheLockItCopiesAndTheTipStaysShown() {
    var persisting = LockModes.NONE.toggled(LockModes.Mode.PERSIST, Optional.of(TEMPLATE));
    var stopped = persisting.toggled(LockModes.Mode.PERSIST, Optional.empty());

    assertThat(persisting.template()).contains(TEMPLATE);
    assertThat(stopped.persist()).isFalse();
    assertThat(stopped.template()).contains(TEMPLATE);
    assertThat(
            persisting
                .tipShown()
                .toggled(LockModes.Mode.QUIET, Optional.empty())
                .placementTipShown())
        .isTrue();
  }
}
