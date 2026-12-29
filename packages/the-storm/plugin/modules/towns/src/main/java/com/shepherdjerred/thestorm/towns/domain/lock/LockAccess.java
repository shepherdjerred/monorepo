package com.shepherdjerred.thestorm.towns.domain.lock;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.town.ClaimTrust;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import java.time.InstantSource;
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
 *       friends, explicit groups and staff with bypass;
 *   <li>break: its owner, named movers, members on a town-movable lock and staff;
 *   <li>unlock: its owner and staff. Managing nearby land grants no lock rights;
 *   <li>items move by hopper, dropper, crafter, cart or golem when every locked end has the same
 *       owner, or every locked end is shared with the one town all their owners belong to, and
 *       every unlocked end (a block or a hopper or chest minecart) was placed by one of those
 *       owners, placed by a member of that shared town, or is a pre-existing unplaced non-lockable
 *       transfer container on a matching non-public-build claim. Any other unplaced end, an end
 *       someone else placed, or a second lock owner outside that shared town stops the move.
 * </ul>
 */
public final class LockAccess {

  private final Towns towns;
  private final Friends friends;
  private final InstantSource clock;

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

    default Optional<UUID> nationOf(UUID player) {
      return Optional.empty();
    }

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
    NATION,
    BYPASS,
    /** The lock's type lets people who are not on the list use it. */
    PUBLIC,
    /** The player entered this password lock's word during this session. */
    PASSWORD,
  }

  /**
   * What a player who can open the inventory may do with its items. Full access is the owner, a
   * trusted player, a group share, staff, or a known password.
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
    this(towns, friends, InstantSource.system());
  }

  public LockAccess(Towns towns, Friends friends, InstantSource clock) {
    this.towns = towns;
    this.friends = friends;
    this.clock = clock;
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
    if (lock.ownedByPlayer(player)) {
      return Optional.of(Right.OWNER);
    }
    if (lock.sharing().onlyMe()) {
      return staff(bypass);
    }
    if (lock.trusted().containsKey(player) && lock.sharing().active(player, clock.instant())) {
      return Optional.of(Right.TRUSTED);
    }
    return audience(lock, player, approach.groupMember())
        .or(() -> staff(bypass))
        .or(() -> byType(lock.options().type(), approach.passwordKnown()));
  }

  private Optional<Right> audience(Lock lock, UUID player, boolean groupMember) {
    if (lock.options().sharedWithFriends() && friendOfOwner(lock, player)) {
      return Optional.of(Right.FRIEND);
    }
    if (townShare(lock, player)) {
      return Optional.of(Right.TOWN);
    }
    if (nationShare(lock, player)) {
      return Optional.of(Right.NATION);
    }
    var town = towns.townIdOf(player);
    if (town.isPresent() && lock.options().towns().contains(town.get())) {
      return Optional.of(Right.TOWN);
    }
    return groupMember ? Optional.of(Right.TRUSTED) : Optional.empty();
  }

  private static Optional<Right> byType(LockType type, boolean passwordKnown) {
    return switch (type) {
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
    return publicMovement(lock);
  }

  /** What the lock offers a stranger with no password or group membership. */
  public static Movement visitor(Lock lock) {
    return lock.sharing().onlyMe() || byType(lock.options().type(), false).isEmpty()
        ? Movement.NONE
        : publicMovement(lock);
  }

  private static Movement publicMovement(Lock lock) {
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
    if (lock.trusted().get(player) == LockGrant.MANAGE
        && lock.sharing().active(player, clock.instant())) {
      return Optional.of(Right.TRUSTED);
    }
    if (lock.sharing().groups().townMove()
        && landTown.equals(lock.sharing().groups().town())
        && townShare(lock, player)) {
      return Optional.of(Right.TOWN);
    }
    return staff(bypass);
  }

  /** Why {@code player} may remove the lock, or empty when they may not. */
  public Optional<Right> unlocking(
      Lock lock, UUID player, boolean bypass, Optional<UUID> landTown) {
    if (lock.ownedByPlayer(player)) {
      return Optional.of(Right.OWNER);
    }
    return staff(bypass);
  }

  private static Optional<Right> staff(boolean bypass) {
    return bypass ? Optional.of(Right.BYPASS) : Optional.empty();
  }

  private boolean friendOfOwner(Lock lock, UUID player) {
    return lock.owners().stream().anyMatch(owner -> friends.areFriends(owner, player));
  }

  private boolean nationShare(Lock lock, UUID player) {
    var nation = lock.sharing().groups().nation();
    return nation.isPresent()
        && nation.equals(towns.nationOf(lock.owner()))
        && nation.equals(towns.nationOf(player))
        && !towns.blocksTownShare(player, lock.blocks())
        && !towns.blocksTownShare(lock.owner(), lock.blocks());
  }

  private boolean townShare(Lock lock, UUID player) {
    var ownerTown = towns.townIdOf(lock.owner());
    return ownerTown.filter(lock::sharedWith).isPresent()
        && ownerTown.equals(towns.townIdOf(player))
        && !towns.blocksTownShare(player, lock.blocks())
        && !towns.blocksTownShare(lock.owner(), lock.blocks());
  }

  /** Why redstone is not automatically allowed to run a locked machine on its claim. */
  public enum RedstoneRefusal {
    WILDERNESS,
    PUBLIC_SWITCHES,
    PUBLIC_BUILD,
    CLAIM_ACCESS_WIDER,
    FOREIGN_POWER
  }

  /**
   * Implicit operation requires every controller to have lasting access to the machine. Check
   * public settings first so players get the most specific refusal and can correct the claim.
   */
  public static Optional<RedstoneRefusal> controlsRefusal(Lock lock, Claim claim, Town town) {
    var flags = claim.flags();
    if (flags.has(ClaimFlag.PUBLIC_SWITCHES)) {
      return Optional.of(RedstoneRefusal.PUBLIC_SWITCHES);
    }
    if (flags.has(ClaimFlag.PUBLIC_BUILD)) {
      return Optional.of(RedstoneRefusal.PUBLIC_BUILD);
    }
    if (lock.sharing().onlyMe() || !town.id().equals(claim.townId()) || town.historicalCustody()) {
      return Optional.of(RedstoneRefusal.CLAIM_ACCESS_WIDER);
    }
    var host = ClaimTrust.switchFriendHost(town, claim);
    if (host.isPresent()
        && !(lock.options().sharedWithFriends() && lock.ownedByPlayer(host.get()))) {
      return Optional.of(RedstoneRefusal.CLAIM_ACCESS_WIDER);
    }
    var townMembers = town.members().keySet();
    var holders = claim.resident().map(Set::of).orElse(townMembers);
    return java.util.stream.Stream.concat(claim.trusted().stream(), holders.stream())
            .allMatch(player -> opensByRight(lock, player, townMembers, claim))
        ? Optional.empty()
        : Optional.of(RedstoneRefusal.CLAIM_ACCESS_WIDER);
  }

  /** True when {@link #controlsRefusal} allows switches on {@code claim} to run this machine. */
  public static boolean controlsOpenTo(Lock lock, Claim claim, Town town) {
    return controlsRefusal(lock, claim, town).isEmpty();
  }

  /**
   * True when {@code player} opens {@code lock} by a lasting right, as {@link #open} grants it:
   * they own it, it trusts them, or it is shared with the town while they and its primary owner are
   * both in {@code townMembers}. A personal claim suppresses automatic group access. A historical
   * owner never stands in for the primary owner's town.
   */
  private static boolean opensByRight(Lock lock, UUID player, Set<UUID> townMembers, Claim claim) {
    return lock.ownedByPlayer(player)
        || (lock.trusted().containsKey(player) && !lock.sharing().expiries().containsKey(player))
        || (lock.sharedWith(claim.townId())
            && townMembers.contains(player)
            && townMembers.contains(lock.owner())
            && claim.resident().isEmpty());
  }

  /**
   * A non-{@link ClaimFlag#PUBLIC_BUILD} claim holding an unplaced non-lockable transfer container
   * (such as a composter placed before placer tracking existed). {@code resident} is present on a
   * personal chunk, so only that resident's locks match it.
   */
  public record ClaimContext(UUID townId, Optional<UUID> resident) {

    public ClaimContext(UUID townId) {
      this(townId, Optional.empty());
    }
  }

  /**
   * One end of an item move: either a locked block, an unlocked block or minecart with a recorded
   * placer, or an unlocked end with no recorded placer.
   */
  public sealed interface TransferEnd {

    /**
     * A locked end owned by {@code owner}. {@code sharedTown} is the town it is shared with (its
     * owner's town when shared and not on a personal chunk). {@code ownClaimTown} is the town or
     * camp claim the locked block stands on when {@code owner} belongs to that town or camp and
     * holds the chunk.
     */
    record Locked(UUID owner, Optional<UUID> sharedTown, Optional<UUID> ownClaimTown)
        implements TransferEnd {}

    /** An unlocked block or minecart placed by {@code placer}, with their town if any. */
    record Placed(UUID placer, Optional<UUID> placerTown) implements TransferEnd {}

    /**
     * An unlocked end with no recorded placer. {@code nonLockableClaim} is present only for a
     * non-lockable transfer container standing on a non-{@link ClaimFlag#PUBLIC_BUILD} claim.
     */
    record Unplaced(Optional<ClaimContext> nonLockableClaim) implements TransferEnd {}

    default Optional<UUID> lockOwner() {
      return this instanceof Locked(var owner, _, _) ? Optional.of(owner) : Optional.empty();
    }

    default Optional<UUID> placedBy() {
      return this instanceof Placed(var placer, _) ? Optional.of(placer) : Optional.empty();
    }

    static TransferEnd locked(UUID owner) {
      return new Locked(owner, Optional.empty(), Optional.empty());
    }

    /** A locked end with optional town sharing and own-claim town context. */
    static TransferEnd locked(UUID owner, Optional<UUID> sharedTown, Optional<UUID> ownClaimTown) {
      return new Locked(owner, sharedTown, ownClaimTown);
    }

    /** A lock {@code owner} shares with {@code town}, the town they belong to. */
    static TransferEnd lockedSharedWith(UUID owner, UUID town) {
      return new Locked(owner, Optional.of(town), Optional.empty());
    }

    /** An unlocked block or minecart {@code player} placed, with no town recorded. */
    static TransferEnd placedBy(UUID player) {
      return new Placed(player, Optional.empty());
    }

    /** An unlocked block or minecart {@code player} placed, with their town if any. */
    static TransferEnd placedBy(UUID player, Optional<UUID> placerTown) {
      return new Placed(player, placerTown);
    }

    /** An unlocked end with no recorded placer and no eligible claim context. */
    static TransferEnd unplaced() {
      return new Unplaced(Optional.empty());
    }

    /**
     * An unplaced non-lockable transfer container on a non-{@link ClaimFlag#PUBLIC_BUILD} claim of
     * {@code claimTown}, optionally personal to {@code resident}.
     */
    static TransferEnd unplacedNonLockable(UUID claimTown, Optional<UUID> resident) {
      return new Unplaced(Optional.of(new ClaimContext(claimTown, resident)));
    }

    /**
     * An unplaced non-lockable transfer container on a shared non-{@link ClaimFlag#PUBLIC_BUILD}
     * claim of {@code claimTown}.
     */
    static TransferEnd unplacedNonLockable(UUID claimTown) {
      return unplacedNonLockable(claimTown, Optional.empty());
    }
  }

  /** Why an item move between locked and unlocked ends is refused. */
  public enum TransferRefusal {
    OTHER_OWNER,
    NO_PLACER,
    OTHER_PLACER
  }

  private record TransferContext(
      List<TransferEnd.Locked> locked, List<UUID> owners, Optional<UUID> sharedTown) {}

  /**
   * Why items may not move between {@code ends}, or empty when they may. Nobody locking any end
   * allows the move. Otherwise every lock must belong to one owner, or every lock must be shared
   * with the one town its owner belongs to; and every unlocked end must have been placed by one of
   * those owners, placed by a member of that shared town, or be a pre-existing unplaced
   * non-lockable transfer container on a matching non-public-build claim.
   */
  public static Optional<TransferRefusal> blocked(Collection<TransferEnd> ends) {
    var locked =
        ends.stream()
            .filter(TransferEnd.Locked.class::isInstance)
            .map(TransferEnd.Locked.class::cast)
            .toList();
    if (locked.isEmpty()) {
      return Optional.empty();
    }
    var owners = locked.stream().map(TransferEnd.Locked::owner).distinct().toList();
    var sharedTown = sharedWithOneTown(locked);
    if (owners.size() != 1 && sharedTown.isEmpty()) {
      return Optional.of(TransferRefusal.OTHER_OWNER);
    }
    var context = new TransferContext(locked, owners, sharedTown);
    TransferRefusal otherPlacer = null;
    for (var end : ends) {
      switch (end) {
        case TransferEnd.Locked _ -> {}
        case TransferEnd.Placed(var placer, var placerTown) -> {
          if (!placerAllowed(placer, placerTown, context)) {
            otherPlacer = TransferRefusal.OTHER_PLACER;
          }
        }
        case TransferEnd.Unplaced(var claimOpt) -> {
          var claim = claimOpt.orElse(null);
          if (claim == null || !unplacedClaimAllowed(claim, context)) {
            return Optional.of(TransferRefusal.NO_PLACER);
          }
        }
      }
    }
    return Optional.ofNullable(otherPlacer);
  }

  private static Optional<UUID> sharedWithOneTown(List<TransferEnd.Locked> locked) {
    var towns = locked.stream().map(TransferEnd.Locked::sharedTown).distinct().toList();
    return towns.size() == 1 ? towns.getFirst() : Optional.empty();
  }

  private static boolean placerAllowed(
      UUID placer, Optional<UUID> placerTown, TransferContext context) {
    return context.owners().contains(placer)
        || (context.sharedTown().isPresent() && context.sharedTown().equals(placerTown));
  }

  private static boolean unplacedClaimAllowed(ClaimContext claim, TransferContext context) {
    var resident = claim.resident().orElse(null);
    if (resident != null) {
      return context.owners().size() == 1
          && context.owners().getFirst().equals(resident)
          && allLockedOnOwnClaim(context.locked(), claim.townId());
    }
    if (context.sharedTown().filter(claim.townId()::equals).isPresent()) {
      return true;
    }
    return context.owners().size() == 1 && allLockedOnOwnClaim(context.locked(), claim.townId());
  }

  private static boolean allLockedOnOwnClaim(List<TransferEnd.Locked> locked, UUID townId) {
    return locked.stream().allMatch(end -> end.ownClaimTown().filter(townId::equals).isPresent());
  }

  /** True when {@link #blocked} allows {@code ends}. */
  public static boolean mayTransfer(Collection<TransferEnd> ends) {
    return blocked(ends).isEmpty();
  }
}
