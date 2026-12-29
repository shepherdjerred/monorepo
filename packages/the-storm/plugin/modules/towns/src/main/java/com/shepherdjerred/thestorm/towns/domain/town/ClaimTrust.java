package com.shepherdjerred.thestorm.towns.domain.town;

import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict.Gate;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict.Source;
import com.shepherdjerred.thestorm.towns.domain.protection.OutsiderAccess;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import java.util.EnumSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * How far a claim trusts a player: members by their rank; players the claim trusts (see {@code
 * /claim trust}) for building, containers and switches on that one chunk; friends of the chunk's
 * resident, or of the town's owner elsewhere, when the claim has {@link ClaimFlag#FRIENDS} on; and
 * everyone else not at all.
 */
public final class ClaimTrust {

  /** Friendships as claims need them: asked each time a check runs, never stored on the claim. */
  @FunctionalInterface
  public interface Friends {

    /** Nobody is anyone's friend, as when the friends module is switched off. */
    Friends NONE = (a, b) -> false;

    boolean areFriends(UUID a, UUID b);
  }

  public record Request(Town town, Claim claim, UUID player, Act act) {}

  private final Friends friends;

  private ClaimTrust(Friends friends) {
    this.friends = friends;
  }

  /** Claim trust that counts friendships through {@code friends}. */
  public static ClaimTrust withFriends(Friends friends) {
    return new ClaimTrust(friends);
  }

  /**
   * How far {@code claim}, held by {@code town}, trusts {@code player} for {@code act}, with no
   * friends.
   */
  public static TrustLevel of(Town town, Claim claim, UUID player, Act act) {
    return new ClaimTrust(Friends.NONE).trust(town, claim, player, act);
  }

  /** How far {@code claim}, held by {@code town}, trusts {@code player} for {@code act}. */
  public TrustLevel trust(Town town, Claim claim, UUID player, Act act) {
    return evaluate(
            new Request(town, claim, player, act), TownCharter.Preset.STANDARD.charter(), Set.of())
        .level();
  }

  /** Additional sources are independently verified named invitations or membership agreements. */
  public LandVerdict evaluate(Request request, TownCharter charter, Set<Source> grants) {
    var town = request.town();
    var claim = request.claim();
    var player = request.player();
    if (!town.id().equals(claim.townId()))
      throw new IllegalArgumentException(town.name() + " does not hold " + claim.chunk());
    var resident = claim.resident();
    var role = town.roleOf(player);
    if (resident.filter(player::equals).isPresent()) {
      return LandVerdict.allow(role.map(TownRole::trust).orElseThrow(), Set.of(Source.RESIDENT));
    }
    if (resident.isEmpty() && role.isPresent())
      return LandVerdict.allow(role.orElseThrow().trust(), Set.of(Source.MEMBER));
    if (resident.isPresent() && role.isEmpty() && !charter.outsideHomes())
      return LandVerdict.deny(Gate.OUTSIDE_BUILDERS);
    return invited(request, charter, grants);
  }

  private LandVerdict invited(Request request, TownCharter charter, Set<Source> grants) {
    var claim = request.claim();
    var resident = claim.resident();
    var act = request.act();
    var player = request.player();
    var sources = EnumSet.noneOf(Source.class);
    sources.addAll(grants);
    var action = act.action();
    boolean direct = coveredByClaimTrust(action) && claim.trusted().contains(player);
    if (direct) sources.add(Source.TRUST);
    boolean friend = friendAccess(request, charter, sources);
    if (resident.isEmpty() && OutsiderAccess.opens(act, claim.flags())) sources.add(Source.PUBLIC);
    if (direct || friend || sources.contains(Source.BUILDER)) {
      return LandVerdict.allow(TrustLevel.TRUSTED, sources);
    }
    if (sources.contains(Source.PUBLIC)) return LandVerdict.allow(TrustLevel.OUTSIDER, sources);
    if (!sources.isEmpty()) {
      return new LandVerdict(
          TrustLevel.GUEST,
          sources,
          action == Action.BREAK ? Optional.of(Gate.OWN_PLACEMENTS_ONLY) : Optional.empty());
    }
    return LandVerdict.deny(resident.isPresent() ? Gate.PERSONAL : Gate.NO_GRANT);
  }

  /** The same friend audience must be covered by any implicit permission to power a machine. */
  public static Optional<UUID> switchFriendHost(Town town, Claim claim) {
    if (claim.flags().friendsOff() || town.historicalCustody()) return Optional.empty();
    if (town.isCamp() || claim.resident().isPresent() || claim.flags().has(ClaimFlag.FRIENDS)) {
      return Optional.of(claim.resident().orElseGet(town::owner));
    }
    return Optional.empty();
  }

  /** Preserve an explicit legacy owner-friends group without promoting every resident's friends. */
  private boolean friendAccess(Request request, TownCharter charter, Set<Source> sources) {
    var town = request.town();
    var claim = request.claim();
    var player = request.player();
    var action = request.act().action();
    var flags = claim.flags();
    if (flags.friendsOff() || !coveredByClaimTrust(action) || town.historicalCustody())
      return false;
    var host = switchFriendHost(town, claim);
    if (host.isPresent()) {
      if (friends.areFriends(host.get(), player)) {
        sources.add(Source.FRIEND);
        return true;
      }
    } else if (charter.friendGuests()
        && (action == Action.BUILD || action == Action.BREAK)
        && town.members().keySet().stream()
            .anyMatch(member -> friends.areFriends(member, player))) {
      sources.add(Source.FRIEND);
    }
    return false;
  }

  /**
   * True for what claim trust grants: building and breaking, containers, and doors, switches and
   * redstone. Animals and villagers, teleports and homes stay the town's own.
   */
  public static boolean coveredByClaimTrust(Action action) {
    return switch (action) {
      case BUILD, BREAK, PLACE_ENTITY, OPEN_CONTAINER, INTERACT, USE_REDSTONE -> true;
      case DAMAGE_ENTITY, INTERACT_ENTITY, ATTACK_PLAYER, TELEPORT_INTO, SET_HOME -> false;
    };
  }
}
