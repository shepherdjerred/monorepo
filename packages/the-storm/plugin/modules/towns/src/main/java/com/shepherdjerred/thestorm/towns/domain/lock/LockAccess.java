package com.shepherdjerred.thestorm.towns.domain.lock;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import java.util.Collection;
import java.util.List;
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
 *       owner, or every locked end is shared with the one town all their owners belong to, and
 *       every unlocked end (a block or a hopper or chest minecart) was placed by one of those
 *       owners. An unlocked end nobody placed, one someone else placed, or a second lock owner
 *       outside that shared town stops the move.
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
   * True when everyone who may work the switches on {@code claim} may open {@code lock} anyway, so
   * a locked machine there may run from redstone without its owner allowing it: working its
   * controls gives nobody more than opening it would. That holds when the claim's switches and
   * building are not public; every player trusted on the chunk may open the lock; friends work it
   * only when the lock is shared with the friends of the chunk's host; and the players who hold the
   * chunk (its resident, else every member of {@code townMembers}) may open the lock, as its
   * owners, by trust, or by a town share among members. A claim private to the lock's owner always
   * qualifies.
   *
   * @param host whose friends {@link ClaimFlag#FRIENDS} lets in: the resident, else the town owner
   */
  public static boolean controlsOpenTo(Lock lock, Claim claim, Set<UUID> townMembers, UUID host) {
    var flags = claim.flags();
    if (flags.has(ClaimFlag.PUBLIC_SWITCHES) || flags.has(ClaimFlag.PUBLIC_BUILD)) {
      return false;
    }
    if (flags.has(ClaimFlag.FRIENDS)
        && !(lock.options().sharedWithFriends() && lock.ownedByPlayer(host))) {
      return false;
    }
    var resident = claim.resident();
    if (!claim.trusted().stream()
        .allMatch(player -> opensByRight(lock, player, townMembers, resident))) {
      return false;
    }
    var holders = resident.map(Set::of).orElse(townMembers);
    return holders.stream().allMatch(player -> opensByRight(lock, player, townMembers, resident));
  }

  /**
   * True when {@code player} opens {@code lock} by a lasting right, as {@link #open} grants it:
   * they own it, it trusts them, or it is shared with the town while they and its primary owner are
   * both in {@code townMembers}. On a personal chunk the town share opens it for the resident only,
   * and a historical owner never stands in for the primary owner's town.
   */
  private static boolean opensByRight(
      Lock lock, UUID player, Set<UUID> townMembers, Optional<UUID> resident) {
    return lock.ownedByPlayer(player)
        || lock.trusted().containsKey(player)
        || (lock.options().sharedWithTown()
            && townMembers.contains(player)
            && townMembers.contains(lock.owner())
            && resident.map(player::equals).orElse(true));
  }

  /**
   * One end of an item move. {@code lockOwner} is empty when nobody locked that end. {@code
   * placedBy} is who placed an unlocked block or minecart, empty for a generated block or a cart
   * nobody placed by hand. {@code sharedTown} is the town a locked end is shared with: its owner's
   * town, when the owner shares the lock with it.
   */
  public record TransferEnd(
      Optional<UUID> lockOwner, Optional<UUID> placedBy, Optional<UUID> sharedTown) {

    public static TransferEnd locked(UUID owner) {
      return new TransferEnd(Optional.of(owner), Optional.empty(), Optional.empty());
    }

    /** A lock {@code owner} shares with {@code town}, the town they belong to. */
    public static TransferEnd lockedSharedWith(UUID owner, UUID town) {
      return new TransferEnd(Optional.of(owner), Optional.empty(), Optional.of(town));
    }

    /** An unlocked block or minecart {@code player} placed. */
    public static TransferEnd placedBy(UUID player) {
      return new TransferEnd(Optional.empty(), Optional.of(player), Optional.empty());
    }

    /** An unlocked end with no recorded placer. */
    public static TransferEnd unplaced() {
      return new TransferEnd(Optional.empty(), Optional.empty(), Optional.empty());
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
   * allows the move. Otherwise every lock must belong to one owner, or every lock must be shared
   * with the one town its owner belongs to, and every unlocked end must have been placed by one of
   * those owners.
   */
  public static Optional<TransferRefusal> blocked(Collection<TransferEnd> ends) {
    var locked = ends.stream().filter(end -> end.lockOwner().isPresent()).toList();
    if (locked.isEmpty()) {
      return Optional.empty();
    }
    var owners = locked.stream().map(end -> end.lockOwner().orElseThrow()).distinct().toList();
    if (owners.size() != 1 && !sharedWithOneTown(locked)) {
      return Optional.of(TransferRefusal.OTHER_OWNER);
    }
    TransferRefusal otherPlacer = null;
    for (var end : ends) {
      if (end.lockOwner().isPresent()) {
        continue;
      }
      var placed = end.placedBy().orElse(null);
      if (placed == null) {
        return Optional.of(TransferRefusal.NO_PLACER);
      }
      if (!owners.contains(placed)) {
        otherPlacer = TransferRefusal.OTHER_PLACER;
      }
    }
    return Optional.ofNullable(otherPlacer);
  }

  private static boolean sharedWithOneTown(List<TransferEnd> locked) {
    var towns = locked.stream().map(TransferEnd::sharedTown).distinct().toList();
    return towns.size() == 1 && towns.getFirst().isPresent();
  }

  /** True when {@link #blocked} allows {@code ends}. */
  public static boolean mayTransfer(Collection<TransferEnd> ends) {
    return blocked(ends).isEmpty();
  }
}
