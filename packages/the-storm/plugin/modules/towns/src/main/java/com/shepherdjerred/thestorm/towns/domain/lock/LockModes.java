package com.shepherdjerred.thestorm.towns.domain.lock;

import java.util.Optional;
import java.util.UUID;

/**
 * A player's lock preferences. They stay until changed. A player with no stored preferences has
 * auto-lock on for every kind, new locks open to their town and friends, nothing else on, and has
 * not yet been told where the settings are.
 *
 * @param persist the next lock copies the template lock's type, flags and access
 * @param autoLock the master switch: placing a container, door or frame locks it
 * @param autoLockContainers auto-lock containers (chests, barrels, furnaces and the like)
 * @param autoLockDoors auto-lock doors, trapdoors and fence gates
 * @param autoLockEntities auto-lock item frames and armor stands
 * @param defaultTown a new lock opens for the owner's town or camp mates
 * @param defaultFriends a new lock opens for the owner's friends
 * @param dropTransfer dropping an item puts it in the container being looked at
 * @param quiet successful lock commands stay quiet
 * @param placementTipShown the one-time note about these settings was sent
 * @param template the lock persist copies; empty until one is chosen
 */
public record LockModes(
    boolean persist,
    boolean autoLock,
    boolean autoLockContainers,
    boolean autoLockDoors,
    boolean autoLockEntities,
    boolean defaultTown,
    boolean defaultFriends,
    boolean dropTransfer,
    boolean quiet,
    boolean placementTipShown,
    Optional<UUID> template) {

  /** What a player with no stored preferences has. */
  public static final LockModes NONE =
      new LockModes(
          false, true, true, true, true, true, true, false, false, false, Optional.empty());

  /** Which setting a command or menu click changes. */
  public enum Mode {
    PERSIST,
    AUTO_LOCK,
    CONTAINERS,
    DOORS,
    ENTITIES,
    DEFAULT_TOWN,
    DEFAULT_FRIENDS,
    DROP_TRANSFER,
    QUIET
  }

  /** What a block or entity a player places is, for the per-kind auto-lock switches. */
  public enum Kind {
    CONTAINER,
    DOOR,
    ENTITY
  }

  /** This mode flipped. Turning persist on keeps {@code captured} when it names a lock. */
  public LockModes toggled(Mode mode, Optional<UUID> captured) {
    return new LockModes(
        flip(mode == Mode.PERSIST, persist),
        flip(mode == Mode.AUTO_LOCK, autoLock),
        flip(mode == Mode.CONTAINERS, autoLockContainers),
        flip(mode == Mode.DOORS, autoLockDoors),
        flip(mode == Mode.ENTITIES, autoLockEntities),
        flip(mode == Mode.DEFAULT_TOWN, defaultTown),
        flip(mode == Mode.DEFAULT_FRIENDS, defaultFriends),
        flip(mode == Mode.DROP_TRANSFER, dropTransfer),
        flip(mode == Mode.QUIET, quiet),
        placementTipShown,
        mode == Mode.PERSIST ? captured.or(this::template) : template);
  }

  /** This mode set to {@code value}; the same preferences when it already is. */
  public LockModes with(Mode mode, boolean value, Optional<UUID> captured) {
    return on(mode) == value ? this : toggled(mode, captured);
  }

  /** The same preferences once the one-time placement note has been sent. */
  public LockModes tipShown() {
    return new LockModes(
        persist,
        autoLock,
        autoLockContainers,
        autoLockDoors,
        autoLockEntities,
        defaultTown,
        defaultFriends,
        dropTransfer,
        quiet,
        true,
        template);
  }

  public boolean on(Mode mode) {
    return switch (mode) {
      case PERSIST -> persist;
      case AUTO_LOCK -> autoLock;
      case CONTAINERS -> autoLockContainers;
      case DOORS -> autoLockDoors;
      case ENTITIES -> autoLockEntities;
      case DEFAULT_TOWN -> defaultTown;
      case DEFAULT_FRIENDS -> defaultFriends;
      case DROP_TRANSFER -> dropTransfer;
      case QUIET -> quiet;
    };
  }

  /** True when placing a block or entity of {@code kind} locks it: the master and its switch. */
  public boolean autoLocks(Kind kind) {
    return autoLock
        && switch (kind) {
          case CONTAINER -> autoLockContainers;
          case DOOR -> autoLockDoors;
          case ENTITY -> autoLockEntities;
        };
  }

  /** What a new lock of this player allows beyond themselves, before a persist template applies. */
  public Lock.Options startingOptions() {
    return Lock.Options.NONE.withShared(defaultTown).withFriends(defaultFriends);
  }

  private static boolean flip(boolean hit, boolean value) {
    return hit != value;
  }
}
