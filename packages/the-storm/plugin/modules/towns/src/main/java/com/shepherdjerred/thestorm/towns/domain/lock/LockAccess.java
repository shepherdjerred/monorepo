package com.shepherdjerred.thestorm.towns.domain.lock;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import java.util.Collection;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Who may open, break and unlock a locked container, and whether items may move in or out of one.
 *
 * <ul>
 *   <li>open: its owner, the players they trust, the owner's friends when the owner shares it with
 *       friends, their town mates when the owner shares it with the town, the managers of the claim
 *       it stands on when the owner is not a member of that town, and staff with bypass;
 *   <li>break: its owner, players trusted to manage it, those claim managers, and staff; sharing
 *       with the town never lets anyone break it;
 *   <li>unlock: its owner, those claim managers, and staff;
 *   <li>items move by hopper, dropper, crafter, cart or golem when every locked end has the same
 *       owner and every unlocked block was placed by that owner. An unlocked block nobody placed,
 *       one someone else placed, a second lock owner, or a minecart (it cannot record a placer)
 *       stops the move.
 * </ul>
 */
public final class LockAccess {

  private final Towns towns;
  private final Friends friends;

  /** Friendships as locks need them: asked each time a check runs, never stored on the lock. */
  @FunctionalInterface
  public interface Friends {

    /** Nobody is anyone's friend, as when the friends module is switched off. */
    Friends NONE = (a, b) -> false;

    boolean areFriends(UUID a, UUID b);
  }

  /** Towns as locks need them. */
  public interface Towns {

    Optional<UUID> townIdOf(UUID player);

    /** True when {@code player} is the owner or an assistant of {@code townId}. */
    boolean manages(UUID player, UUID townId);

    /**
     * True when one of {@code blocks} is a personal chunk whose resident is not {@code player}, so
     * sharing the lock with the town does not open it for them.
     */
    default boolean blocksTownShare(
        UUID player,
        java.util.Collection<com.shepherdjerred.thestorm.towns.domain.land.BlockPos> blocks) {
      return false;
    }
  }

  /** Why a player may use a lock; staff hear when they only got in by bypass. */
  public enum Right {
    OWNER,
    TRUSTED,
    /** A friend of the owner, on a lock shared with friends; opens, never breaks. */
    FRIEND,
    TOWN,
    LAND_MANAGER,
    BYPASS,
    /** The lock's type lets people who are not on the list use it. */
    PUBLIC,
    /** The player entered this password lock's word during this session. */
    PASSWORD,
  }

  /**
   * What a player who can open the inventory may do with its items. Full access is the owner, a
   * trusted player, a town share, a land manager, staff, or a known password.
   */
  public enum Movement {
    FULL,
    PUT,
    TAKE,
    LOOK,
    NONE
  }

  /**
   * Extra facts about an open that are not the player or the lock: the claim they stand on, whether
   * they already typed the password, and whether they hold one of the lock's groups.
   */
  public record Approach(Optional<UUID> landTown, boolean passwordKnown, boolean groupMember) {

    public Approach(Optional<UUID> landTown) {
      this(landTown, false, false);
    }
  }

  public LockAccess(Towns towns) {
    this(towns, Friends.NONE);
  }

  public LockAccess(Towns towns, Friends friends) {
    this.towns = towns;
    this.friends = friends;
  }

  /**
   * Why {@code player} may open the container {@code lock} protects, standing on the claim of
   * {@code landTown} (empty off claims), or empty when they may not.
   */
  public Optional<Right> open(Lock lock, UUID player, boolean bypass, Optional<UUID> landTown) {
    return open(lock, player, bypass, new Approach(landTown));
  }

  /**
   * Why {@code player} may open {@code lock}. {@code approach} carries the claim, a known password,
   * and group membership.
   */
  public Optional<Right> open(Lock lock, UUID player, boolean bypass, Approach approach) {
    var landTown = approach.landTown();
    var passwordKnown = approach.passwordKnown();
    var groupMember = approach.groupMember();
    if (lock.ownedByPlayer(player)) {
      return Optional.of(Right.OWNER);
    }
    if (lock.trusted().containsKey(player)) {
      return Optional.of(Right.TRUSTED);
    }
    if (lock.options().sharedWithFriends() && friendOfOwner(lock, player)) {
      return Optional.of(Right.FRIEND);
    }
    if (lock.options().sharedWithTown()
        && sameTown(lock.owner(), player)
        && !towns.blocksTownShare(player, lock.blocks())) {
      return Optional.of(Right.TOWN);
    }
    var town = towns.townIdOf(player);
    if (town.isPresent() && lock.options().towns().contains(town.get())) {
      return Optional.of(Right.TOWN);
    }
    if (groupMember) {
      return Optional.of(Right.TRUSTED);
    }
    var staff = managerOrStaff(lock, player, bypass, landTown);
    if (staff.isPresent()) {
      return staff;
    }
    return switch (lock.options().type()) {
      case PRIVATE -> Optional.empty();
      case PASSWORD -> passwordKnown ? Optional.of(Right.PASSWORD) : Optional.empty();
      case PUBLIC, DONATION, SUPPLY, DISPLAY -> Optional.of(Right.PUBLIC);
    };
  }

  /** How {@code player} may move items once the inventory is open. */
  public Movement movement(Lock lock, UUID player, boolean bypass, Optional<UUID> landTown) {
    return movement(lock, player, bypass, new Approach(landTown));
  }

  /** How {@code player} may move items once the inventory is open. */
  public Movement movement(Lock lock, UUID player, boolean bypass, Approach approach) {
    var right = open(lock, player, bypass, approach);
    if (right.isEmpty()) {
      return Movement.NONE;
    }
    if (right.get() != Right.PUBLIC) {
      return Movement.FULL;
    }
    return switch (lock.options().type()) {
      case PUBLIC, PRIVATE, PASSWORD -> Movement.FULL;
      case DONATION -> Movement.PUT;
      case SUPPLY -> Movement.TAKE;
      case DISPLAY -> Movement.LOOK;
    };
  }

  /** Why {@code player} may break the locked container, or empty when they may not. */
  public Optional<Right> breaking(Lock lock, UUID player, boolean bypass, Optional<UUID> landTown) {
    if (lock.ownedByPlayer(player)) {
      return Optional.of(Right.OWNER);
    }
    if (lock.trusted().get(player) == LockGrant.MANAGE) {
      return Optional.of(Right.TRUSTED);
    }
    return managerOrStaff(lock, player, bypass, landTown);
  }

  /** Why {@code player} may remove the lock, or empty when they may not. */
  public Optional<Right> unlocking(
      Lock lock, UUID player, boolean bypass, Optional<UUID> landTown) {
    if (lock.ownedByPlayer(player)) {
      return Optional.of(Right.OWNER);
    }
    return managerOrStaff(lock, player, bypass, landTown);
  }

  private Optional<Right> managerOrStaff(
      Lock lock, UUID player, boolean bypass, Optional<UUID> landTown) {
    if (landTown.isPresent()
        && towns.manages(player, landTown.get())
        && !landTown.equals(towns.townIdOf(lock.owner()))) {
      return Optional.of(Right.LAND_MANAGER);
    }
    return bypass ? Optional.of(Right.BYPASS) : Optional.empty();
  }

  private boolean friendOfOwner(Lock lock, UUID player) {
    return lock.owners().stream().anyMatch(owner -> friends.areFriends(owner, player));
  }

  private boolean sameTown(UUID owner, UUID player) {
    var ownerTown = towns.townIdOf(owner);
    return ownerTown.isPresent() && ownerTown.equals(towns.townIdOf(player));
  }

  /**
   * True when a claim lets nobody but {@code owner} work its switches: {@code owner} is its town's
   * only member, nobody else is trusted on it, and neither its switches nor its building are public
   * and it is not open to friends. A locked machine there may run from redstone without its owner
   * allowing it, since every lever and button around it is theirs to use alone.
   */
  public static boolean privateTo(UUID owner, Claim claim, Set<UUID> townMembers) {
    return townMembers.equals(Set.of(owner))
        && claim.trusted().isEmpty()
        && claim.resident().map(owner::equals).orElse(true)
        && !claim.flags().has(ClaimFlag.PUBLIC_SWITCHES)
        && !claim.flags().has(ClaimFlag.PUBLIC_BUILD)
        && !claim.flags().has(ClaimFlag.FRIENDS);
  }

  /**
   * One end of an item move. {@code lockOwner} is empty when nobody locked that block. {@code
   * placedBy} is who placed an unlocked block, empty for a generated block or a minecart.
   */
  public record TransferEnd(Optional<UUID> lockOwner, Optional<UUID> placedBy) {

    public static TransferEnd locked(UUID owner) {
      return new TransferEnd(Optional.of(owner), Optional.empty());
    }

    /** An unlocked block {@code player} placed. */
    public static TransferEnd placedBy(UUID player) {
      return new TransferEnd(Optional.empty(), Optional.of(player));
    }

    /** An unlocked end with no recorded placer, including a hopper minecart. */
    public static TransferEnd unplaced() {
      return new TransferEnd(Optional.empty(), Optional.empty());
    }
  }

  /** Why an item move between locked and unlocked ends is refused. */
  public enum TransferRefusal {
    OTHER_OWNER,
    NO_PLACER,
    OTHER_PLACER
  }

  /**
   * Why items may not move between {@code ends}, or empty when they may. Nobody locking any end
   * allows the move. Otherwise every lock must belong to one owner, and every unlocked block must
   * have been placed by that owner.
   */
  public static Optional<TransferRefusal> blocked(Collection<TransferEnd> ends) {
    var owners =
        ends.stream().map(TransferEnd::lockOwner).flatMap(Optional::stream).distinct().toList();
    if (owners.isEmpty()) {
      return Optional.empty();
    }
    if (owners.size() != 1) {
      return Optional.of(TransferRefusal.OTHER_OWNER);
    }
    var owner = owners.getFirst();
    TransferRefusal otherPlacer = null;
    for (var end : ends) {
      if (end.lockOwner().isPresent()) {
        continue;
      }
      var placed = end.placedBy().orElse(null);
      if (placed == null) {
        return Optional.of(TransferRefusal.NO_PLACER);
      }
      if (!owner.equals(placed)) {
        otherPlacer = TransferRefusal.OTHER_PLACER;
      }
    }
    return Optional.ofNullable(otherPlacer);
  }

  /** True when {@link #blocked} allows {@code ends}. */
  public static boolean mayTransfer(Collection<TransferEnd> ends) {
    return blocked(ends).isEmpty();
  }
}
