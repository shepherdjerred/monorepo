package com.shepherdjerred.thestorm.towns.domain;

import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.towns.domain.claiming.ClaimProblem;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.lock.LockProblem;
import com.shepherdjerred.thestorm.towns.domain.pvp.PvpProblem;
import com.shepherdjerred.thestorm.towns.domain.town.TownNames;
import com.shepherdjerred.thestorm.towns.domain.town.TownProblem;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Function;

/** The sentences players read when a town or claim command is refused. */
public final class Explanations {

  private static final String BUSY = TownsCopy.commonBusy();

  private Explanations() {}

  /** Explains {@code problem}; {@code townName} names a town by id. */
  public static String explain(ClaimProblem problem, Function<UUID, String> townName) {
    return switch (problem) {
      case ClaimProblem.NotInTown() -> TownsCopy.explainClaimNotInTown();
      case ClaimProblem.CannotManageClaims(var role) ->
          TownsCopy.explainClaimCannotManageClaims(article(role));
      case ClaimProblem.WorldNotClaimable(var world) ->
          TownsCopy.explainClaimWorldNotClaimable(world);
      case ClaimProblem.InsideRegion(var region) -> TownsCopy.explainClaimInsideRegion(region);
      case ClaimProblem.AlreadyClaimed(var town) ->
          TownsCopy.explainClaimAlreadyClaimed(townName.apply(town));
      case ClaimProblem.NotAdjacent() -> TownsCopy.explainClaimNotAdjacent();
      case ClaimProblem.WouldDisconnect() -> TownsCopy.explainClaimWouldDisconnect();
      case ClaimProblem.TooCloseToTown(var town, var buffer) ->
          buffer == 1
              ? TownsCopy.explainClaimTooCloseSingle(buffer, townName.apply(town))
              : TownsCopy.explainClaimTooCloseMany(buffer, townName.apply(town));
      case ClaimProblem.LimitReached(var limit, var nextLimit) ->
          nextLimit > limit
              ? TownsCopy.explainClaimLimitNextTier(limit, nextLimit)
              : TownsCopy.explainClaimLimitReached(limit);
      case ClaimProblem.CampLimitReached(var limit, var ownerHasGovernor, var townLimit) ->
          ownerHasGovernor
              ? TownsCopy.explainClaimCampLimitGovernor(limit, townLimit)
              : TownsCopy.explainClaimCampLimitNoGovernor(limit, townLimit);
      case ClaimProblem.NotClaimed() -> TownsCopy.explainClaimNotClaimed();
      case ClaimProblem.OwnedByOtherTown(var town) ->
          TownsCopy.explainClaimOwnedByOtherTown(townName.apply(town));
      case ClaimProblem.Busy() -> BUSY;
      case ClaimProblem.InvalidRadius(var maximum) -> TownsCopy.expansionRadius(maximum);
      case ClaimProblem.ChangedPreview() -> TownsCopy.expansionExpired();
      case ClaimProblem.NoOwnedHolding(var name) -> TownsCopy.adminLandNoHolding(name);
      case ClaimProblem.OutpostOnly() -> TownsCopy.expansionOutpostOnly();
      case ClaimProblem.NoSlot() -> TownsCopy.expansionNoSlot();
      case ClaimProblem.PublicRoute() -> TownsCopy.expansionPublicRoute();
      case ClaimProblem.TrustsMember(var player) -> TownsCopy.explainClaimTrustsMember(player);
      case ClaimProblem.AlreadyTrusted(var player) -> TownsCopy.explainClaimAlreadyTrusted(player);
      case ClaimProblem.NotTrusted(var player) -> TownsCopy.explainClaimNotTrusted(player);
      case ClaimProblem.FixedCenter() -> TownsCopy.explainClaimFixedCenter();
      case ClaimProblem.OutsideBuildersOff() -> TownsCopy.explainClaimOutsideBuildersOff();
      case ClaimProblem.UnavailableHome() -> TownsCopy.explainClaimUnavailableHome();
      case ClaimProblem.AlreadyPersonal() -> TownsCopy.explainClaimAlreadyPersonal();
      case ClaimProblem.AlreadyShared() -> TownsCopy.explainClaimAlreadyShared();
      case ClaimProblem.NotYourChunk() -> TownsCopy.explainClaimNotYourChunk();
    };
  }

  public static String explain(TownProblem problem) {
    return switch (problem) {
      case TownProblem.AlreadyInTown(var town) -> TownsCopy.explainTownAlreadyInTown(town);
      case TownProblem.AlreadyInCamp() -> TownsCopy.explainTownAlreadyInCamp();
      case TownProblem.NeedsGovernor() -> TownsCopy.explainTownNeedsGovernor();
      case TownProblem.CampFull(var limit) -> TownsCopy.explainTownCampFull(limit);
      case TownProblem.NotACamp() -> TownsCopy.explainTownNotACamp();
      case TownProblem.UseCampDelete() -> TownsCopy.explainTownUseCampDelete();
      case TownProblem.ConfirmCamp() -> TownsCopy.explainTownConfirmCamp();
      case TownProblem.TownsOnly() -> TownsCopy.explainTownTownsOnly();
      case TownProblem.ReservedName(var name) -> TownsCopy.explainTownReservedName(name);
      case TownProblem.InvalidName(var name) ->
          TownsCopy.explainTownInvalidName(name, TownNames.MIN_LENGTH, TownNames.MAX_LENGTH);
      case TownProblem.NameTaken(var name) -> TownsCopy.explainTownNameTaken(name);
      case TownProblem.NotInTown() -> TownsCopy.explainTownNotInTown();
      case TownProblem.NotOwner(var role) -> TownsCopy.explainTownNotOwner(article(role));
      case TownProblem.ConfirmationMismatch(var town) ->
          TownsCopy.explainTownConfirmationMismatch(town);
      case TownProblem.LeaveNation() -> TownsCopy.nationLeaveFirst();
      case TownProblem.Busy() -> BUSY;
      case TownProblem.NoSuchTown(var name) -> TownsCopy.explainTownNoSuchTown(name);
      case TownProblem.NotInvited(var town) -> TownsCopy.explainTownNotInvited(town);
      case TownProblem.OwnerCannotLeave() -> TownsCopy.explainTownOwnerCannotLeave();
      case TownProblem.NotAMember(var player) -> TownsCopy.explainTownNotAMember(player);
      case TownProblem.CannotManageMembers(var role) ->
          TownsCopy.explainTownCannotManageMembers(article(role));
      case TownProblem.Outranked(var player) -> TownsCopy.explainTownOutranked(player);
      case TownProblem.NotYourself() -> TownsCopy.explainTownNotYourself();
      case TownProblem.AlreadyRanked(var player, var role) ->
          TownsCopy.explainTownAlreadyRanked(player, article(role));
      case TownProblem.TargetInTown(var player) -> TownsCopy.explainTownTargetInTown(player);
      case TownProblem.NoPendingTransfer() -> TownsCopy.explainTownNoPendingTransfer();
      case TownProblem.TargetOffline(var player) -> TownsCopy.explainTownTargetOffline(player);
      case TownProblem.NotAGovernor(var player) -> TownsCopy.explainTownNotAGovernor(player);
      case TownProblem.TooMuchLand(var player, var claims, var limit) ->
          TownsCopy.explainTownTooMuchLand(claims, player, limit);
      case TownProblem.TargetInCamp(var player) -> TownsCopy.explainTownTargetInCamp(player);
      case TownProblem.NotHistorical(var town) -> TownsCopy.explainTownNotHistorical(town);
      case TownProblem.CannotManageGuests(var role) ->
          TownsCopy.explainTownCannotManageGuests(article(role));
      case TownProblem.AlreadyGuest(var player) -> TownsCopy.explainTownAlreadyGuest(player);
      case TownProblem.NotGuest(var player) -> TownsCopy.explainTownNotGuest(player);
      case TownProblem.AlreadyAllied(var town) -> TownsCopy.explainTownAlreadyAllied(town);
      case TownProblem.NoAlliance(var town) -> TownsCopy.explainTownNoAlliance(town);
      case TownProblem.AlliancePending(var town) -> TownsCopy.explainTownAlliancePending(town);
    };
  }

  public static String explain(LockProblem problem) {
    return switch (problem) {
      case LockProblem.NotLocked() -> TownsCopy.explainLockNotLocked();
      case LockProblem.AlreadyLocked(var yours) ->
          yours
              ? TownsCopy.explainLockAlreadyLockedYours()
              : TownsCopy.explainLockAlreadyLockedOther();
      case LockProblem.PlacedBySomeoneElse() -> TownsCopy.explainLockPlacedBySomeoneElse();
      case LockProblem.NotYourLand() -> TownsCopy.explainLockNotYourLand();
      case LockProblem.TownsToLock() -> TownsCopy.explainLockTownsToLock();
      case LockProblem.Unchanged(var setting, var on) ->
          TownsCopy.explainLockUnchanged(
              capitalized(setting), on ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff());
      case LockProblem.LimitReached(var limit) -> TownsCopy.explainLockLimitReached(limit);
      case LockProblem.NotYourLock() -> TownsCopy.explainLockNotYourLock();
      case LockProblem.NotYourself() -> TownsCopy.explainLockNotYourself();
      case LockProblem.AlreadyTrusted(var player) -> TownsCopy.explainLockAlreadyTrusted(player);
      case LockProblem.NotTrusted(var player) -> TownsCopy.explainLockNotTrusted(player);
      case LockProblem.Busy() -> BUSY;
      case LockProblem.PasswordMissing() -> TownsCopy.explainLockPasswordMissing();
      case LockProblem.BadEntry(var name) -> TownsCopy.explainLockBadEntry(name);
    };
  }

  /** Explains {@code problem}; {@code now} is when the player asked, for how long to wait. */
  public static String explain(PvpProblem problem, Instant now) {
    return switch (problem) {
      case PvpProblem.AlreadySet(var on) ->
          TownsCopy.explainPvpAlreadySet(
              on ? TownsCopy.commonStateOn() : TownsCopy.commonStateOff());
      case PvpProblem.TooSoon(var next) ->
          TownsCopy.explainPvpTooSoon(wait(Duration.between(now, next)));
      case PvpProblem.InFight(var until) ->
          TownsCopy.explainPvpInFight(wait(Duration.between(now, until)));
      case PvpProblem.Busy() -> BUSY;
    };
  }

  /** A wait as players read it, rounded up: {@code 3 days 4 hours}, {@code 12 minutes}. */
  public static String wait(Duration duration) {
    var minutes = Math.max(1, (duration.toSeconds() + 59) / 60);
    var days = minutes / (24 * 60);
    var hours = minutes / 60 % 24;
    var rest = minutes % 60;
    if (days > 0) {
      var major = plural(days, TownsCopy.commonUnitDay());
      return hours > 0
          ? TownsCopy.commonWaitPair(major, plural(hours, TownsCopy.commonUnitHour()))
          : major;
    }
    if (hours > 0) {
      var major = plural(hours, TownsCopy.commonUnitHour());
      return rest > 0
          ? TownsCopy.commonWaitPair(major, plural(rest, TownsCopy.commonUnitMinute()))
          : major;
    }
    return plural(rest, TownsCopy.commonUnitMinute());
  }

  private static String capitalized(String text) {
    return text.isEmpty()
        ? text
        : text.substring(0, 1).toUpperCase(Locale.ROOT) + text.substring(1);
  }

  private static String plural(long count, String unit) {
    return count == 1
        ? TownsCopy.commonPluralSingle(count, unit)
        : TownsCopy.commonPluralMany(count, unit);
  }

  /** Every flag with its state, such as {@code pvp off, explosions on}. */
  public static String describe(ClaimFlags flags) {
    return Arrays.stream(ClaimFlag.values())
        .map(flag ->
            flags.has(flag)
                ? TownsCopy.commonFlagStateOn(flagName(flag))
                : TownsCopy.commonFlagStateOff(flagName(flag)))
        .collect(joining(", "));
  }

  /** The name players type for {@code flag}, such as {@code public-build}. */
  public static String flagName(ClaimFlag flag) {
    return flag.name().toLowerCase(Locale.ROOT).replace('_', '-');
  }

  private static String article(TownRole role) {
    return switch (role) {
      case OWNER -> TownsCopy.commonRoleArticleOwner();
      case ASSISTANT -> TownsCopy.commonRoleArticleAssistant();
      case MEMBER -> TownsCopy.commonRoleArticleMember();
    };
  }
}
