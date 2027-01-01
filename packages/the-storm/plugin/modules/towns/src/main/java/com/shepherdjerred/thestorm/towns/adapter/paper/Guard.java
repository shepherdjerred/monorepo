package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.ArenaRegions;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Actor;
import com.shepherdjerred.thestorm.towns.domain.protection.Denial;
import com.shepherdjerred.thestorm.towns.domain.protection.ProtectionEngine;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel;
import com.shepherdjerred.thestorm.towns.domain.protection.Verdict;
import com.shepherdjerred.thestorm.towns.domain.protection.Victim;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import com.shepherdjerred.thestorm.towns.domain.world.WorldEffect;
import com.shepherdjerred.thestorm.towns.domain.world.WorldRules;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * The one place listeners ask: resolves Paper positions to land, asks the domain, and tells the
 * player when they are refused. Main thread only.
 */
final class Guard {

  static final String BYPASS_PERMISSION = "thestorm.towns.bypass";

  private final TownsState state;
  private final ProtectionEngine engine;
  private final Notices notices;
  private final Culprits culprits;
  private final SealedWorlds sealed;
  private final ArenaRegions arenas;

  /**
   * What the guard consults.
   *
   * @param sealed worlds where towns protect nothing: no land, no PvP switches, no combat lock
   */
  record Parts(
      TownsState state,
      ProtectionEngine engine,
      Notices notices,
      Culprits culprits,
      SealedWorlds sealed) {}

  Guard(Parts parts, ArenaRegions arenas) {
    this.arenas = arenas;
    this.state = parts.state();
    this.engine = parts.engine();
    this.notices = parts.notices();
    this.culprits = parts.culprits();
    this.sealed = parts.sealed();
  }

  /** True in a world a minigame sealed, where every towns rule stands aside. */
  boolean isSealed(World world) {
    return sealed.isSealed(world);
  }

  Land land(Block block) {
    if (isSealed(block.getWorld())) {
      return new Land.Wilderness();
    }
    return state.landAt(block.getWorld().getName(), block.getX(), block.getY(), block.getZ());
  }

  Land land(BlockState block) {
    if (isSealed(block.getWorld())) {
      return new Land.Wilderness();
    }
    return state.landAt(block.getWorld().getName(), block.getX(), block.getY(), block.getZ());
  }

  Land land(Location location) {
    var world = world(location);
    if (isSealed(world)) {
      return new Land.Wilderness();
    }
    return state.landAt(
        world.getName(), location.getBlockX(), location.getBlockY(), location.getBlockZ());
  }

  Optional<java.util.UUID> automationActor(Location location) {
    var land = land(location);
    if (land instanceof Land.HeritageLand(_, var editors, _)) {
      return editors.size() == 1 ? Optional.of(editors.iterator().next()) : Optional.empty();
    }
    if (land instanceof Land.ParcelLand(var parcel)) {
      return parcel.owners().size() == 1
          ? Optional.of(parcel.owners().iterator().next())
          : Optional.empty();
    }
    if (land instanceof Land.TownLand(var claim)) {
      return claim
          .resident()
          .or(() ->
              state
                  .town(claim.townId())
                  .flatMap(com.shepherdjerred.thestorm.towns.domain.town.Town::mayor));
    }
    return land instanceof Land.Wilderness
        ? Optional.of(com.shepherdjerred.thestorm.core.protection.Protection.SERVER_AUTOMATION)
        : Optional.empty();
  }

  Land land(Entity entity) {
    return land(entity.getLocation());
  }

  /**
   * Where {@code entity} is. Takes an {@link Entity} so a player resolves to its live position,
   * never {@code OfflinePlayer}'s nullable last-known one.
   */
  static Location position(Entity entity) {
    return entity.getLocation();
  }

  static World world(Location location) {
    var world = location.getWorld();
    if (world == null) {
      throw new IllegalArgumentException("location has no world: " + location);
    }
    return world;
  }

  static Actor actor(Player player) {
    return Culprit.of(player).actor();
  }

  /** The player behind {@code entity}, if any (see {@link Culprits}). */
  Optional<Culprit> culprit(@Nullable Entity entity) {
    return culprits.behind(entity);
  }

  Optional<Culprit> culprit(DamageSource source) {
    return culprits.behind(source);
  }

  /**
   * The players answerable for {@code entity}: everyone controlling it (riders, lead holders), else
   * the player behind it (see {@link Culprits#controllers}). Empty when nobody is.
   */
  List<Culprit> controllers(@Nullable Entity entity) {
    return entity == null ? List.of() : culprits.controllers(entity);
  }

  /** True when every one of {@code culprits} may do {@code act} on {@code land}; tells nobody. */
  boolean allPermitQuietly(List<Culprit> culprits, Act act, Land land) {
    for (var culprit : culprits) {
      if (!permitsQuietly(culprit, act, land)) {
        return false;
      }
    }
    return true;
  }

  /** Where {@code entity}'s effect came from, a potion cloud's recorded origin included. */
  Location origin(Entity entity) {
    return culprits.origin(entity);
  }

  Culprits culprits() {
    return culprits;
  }

  ProtectionEngine engine() {
    return engine;
  }

  /** Whether {@code player} holds guest building rights on {@code land} (a pass or an ally). */
  boolean isGuest(Player player, Land land) {
    return land instanceof Land.TownLand(var claim)
        && state.trustOf(player.getUniqueId(), claim, new Act(Action.BUILD, Subject.BLOCK))
            == TrustLevel.GUEST;
  }

  boolean place(Player player, Act act, Land land) {
    return tell(player, engine.decidePlacement(actor(player), act, land));
  }

  Verdict verdict(Player player, Act act, Land land) {
    return engine.decide(actor(player), act, land);
  }

  /** True when {@code player} may do {@code act} on {@code land}; tells them if not. */
  boolean permits(Player player, Act act, Land land) {
    return tell(player, verdict(player, act, land));
  }

  /** As {@link #permits}, without telling the player: for trampling, stepping and knockback. */
  boolean permitsQuietly(Player player, Act act, Land land) {
    return verdict(player, act, land).isAllowed();
  }

  /** True when {@code culprit} may do {@code act} on {@code land}; tells them if online. */
  boolean permits(Culprit culprit, Act act, Land land) {
    return tell(culprit, engine.decide(culprit.actor(), act, land));
  }

  /** As {@link #permitsQuietly(Culprit, Act, Land)} for an actor built once for many checks. */
  boolean permitsQuietly(Actor actor, Act act, Land land) {
    return engine.decide(actor, act, land).isAllowed();
  }

  boolean permitsQuietly(Culprit culprit, Act act, Land land) {
    return engine.decide(culprit.actor(), act, land).isAllowed();
  }

  /**
   * True when {@code player} may pick up {@code item}, lying on {@code land} (see {@link
   * ProtectionEngine#decidePickup}). A claim that keeps its items private tells them so, naming
   * whose items they are; someone else's death drop or gift is refused quietly, as before. Either
   * refusal counts once per pickup window for that player and block, not every tick it repeats.
   */
  boolean permitsPickup(Player player, Entity item, Land land, boolean kept) {
    return switch (engine.decidePickup(actor(player), land, kept)) {
      case Verdict.Allow _ -> true;
      case Verdict.Deny(var denial) -> {
        notices.counts().pickupRefused(player.getUniqueId(), item, denial);
        if (denial instanceof Denial.PrivatePickup) {
          notices.tell(player, denial);
        }
        yield false;
      }
    };
  }

  /** Where the towns module counts its refusals. */
  DenialCounts counts() {
    return notices.counts();
  }

  /** As {@link #permitsPickup}, for a mob's controller, telling nobody. */
  boolean permitsPickupQuietly(Culprit culprit, Land land, boolean kept) {
    return engine.decidePickup(culprit.actor(), land, kept).isAllowed();
  }

  /**
   * True when {@code attacker} may hurt, push or pull {@code victim} (see {@link
   * ProtectionEngine#decideHarm}). Tells the attacker when refused if {@code tell}.
   */
  boolean permitsHarm(Player attacker, Entity victim, boolean tell) {
    return permitsHarm(Culprit.of(attacker), victim, tell);
  }

  boolean permitsHarm(Culprit attacker, Entity victim, boolean tell) {
    if (isSealed(victim.getWorld())) {
      return true;
    }
    var from = land(attacker.from());
    var to = land(victim);
    if (victim instanceof Player player && arenaFight(attacker, player, from, to)) {
      return true;
    }
    var verdict =
        engine.decideHarm(attacker.actor(), from, EntityKinds.victim(victim, attacker.id()), to);
    return tell ? tell(attacker, verdict) : verdict.isAllowed();
  }

  boolean arenaFight(Culprit attacker, Player victim) {
    return arenaFight(attacker, victim, land(attacker.from()), land(victim));
  }

  /** Check both the source and its owner, since a pet or lingering effect can be elsewhere. */
  private boolean arenaFight(Culprit attacker, Player victim, Land from, Land to) {
    var player = attacker.online();
    return from.underlyingLand() instanceof Land.RegionLand(var region)
        && arenaSurface(from)
        && from.equals(to)
        && player != null
        && player.isOnline()
        && from.equals(land(player))
        && arenas.opponents(region, attacker.id(), victim.getUniqueId());
  }

  boolean inBoundArena(org.bukkit.Location location) {
    return land(location).underlyingLand() instanceof Land.RegionLand(var region)
        && arenas.bound(region);
  }

  boolean arenaMovement(Player player, org.bukkit.Location destination) {
    var from = land(player);
    return from.underlyingLand() instanceof Land.RegionLand(var region)
        && arenaSurface(from)
        && from.equals(land(destination))
        && arenas.fighting(region, player.getUniqueId());
  }

  /** Only the server's editor-free Spawn overlay may cover the same registered arena. */
  private static boolean arenaSurface(Land land) {
    return land instanceof Land.RegionLand
        || (land instanceof Land.HeritageLand(var site, var editors, _)
            && site.kind() == HeritageSite.Kind.SERVER
            && site.id().equals("spawn")
            && site.profile() == RegionProfile.SAFE
            && site.editors().isEmpty()
            && editors.isEmpty());
  }

  /**
   * True when {@code player} may use {@code entity}: their own pets and unprotected entities
   * always, anything else as the land allows. Tells them when refused.
   */
  boolean permitsUse(Player player, Entity entity, Act act) {
    if (EntityKinds.isPetOf(entity, player.getUniqueId())) {
      return true;
    }
    return permits(player, act, land(entity));
  }

  /**
   * True when harm nobody can be blamed for, coming from {@code origin}, may reach a player on
   * {@code victimLand} (see {@link ProtectionEngine#allowsUntracedHarm}).
   */
  boolean allowsUntracedHarm(Land origin, Land victimLand) {
    return engine.allowsUntracedHarm(origin, victimLand);
  }

  /** True, telling the player, when {@code entity} is a pet someone else tamed. */
  boolean refuseOthersPet(Player player, Entity entity) {
    if (EntityKinds.victim(entity, player.getUniqueId()) instanceof Victim.OthersPet) {
      notices.denied(player, new Denial.NotYourPet());
      return true;
    }
    return false;
  }

  static boolean flows(WorldEffect effect, Land from, Land to) {
    return WorldRules.allows(effect, from, to);
  }

  boolean flows(WorldEffect effect, Block from, Block to) {
    return WorldRules.allows(effect, land(from), land(to));
  }

  void forget(Player player) {
    notices.forget(player);
  }

  private boolean tell(Culprit culprit, Verdict verdict) {
    var player = culprit.online();
    return player == null ? verdict.isAllowed() : tell(player, verdict);
  }

  private boolean tell(Player player, Verdict verdict) {
    return switch (verdict) {
      case Verdict.Allow _ -> true;
      case Verdict.Deny(var denial) -> {
        notices.denied(player, denial);
        yield false;
      }
    };
  }
}
