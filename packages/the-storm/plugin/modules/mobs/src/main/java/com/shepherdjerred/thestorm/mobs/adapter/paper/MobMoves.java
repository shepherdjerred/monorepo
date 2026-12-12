package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveGeometry.Mark;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveProfiles.Special;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveProjectiles.Aim;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Predicate;
import org.bukkit.GameMode;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;

/** Prepares visible, fixed attacks and executes them only after the combat listener admits them. */
final class MobMoves {
  enum Trigger {
    CLOSE,
    RETREAT,
    INCOMING_MELEE,
    INCOMING_PROJECTILE,
    OUTGOING_MELEE,
    CHARGED_MELEE,
    OUTGOING_PROJECTILE,
    BLOCKED_OUTGOING,
    BLOCKED_INCOMING,
    REFLECTED_PROJECTILE,
    TARGET_LOST_SIGHT,
    MISSED_APPROACH,
    TICK
  }

  record Cast(Special special, Mark mark, Mob mob, Player target) {}

  private final ModuleContext context;
  private final MobReactions reactions;

  MobMoves(ModuleContext context) {
    this.context = context;
    reactions = new MobReactions(context);
  }

  static boolean hasProfile(EntityType type) {
    return MobMoveProfiles.find(type) != null;
  }

  boolean canReact(Mob mob, Player target, Trigger trigger) {
    var profile = MobMoveProfiles.find(mob.getType());
    return profile != null && MobReactions.ready(profile.reaction(), mob, target, trigger);
  }

  void react(Mob mob, Player target, Trigger trigger, Predicate<Player> mayAffect) {
    var profile = MobMoveProfiles.find(mob.getType());
    if (profile != null && MobReactions.ready(profile.reaction(), mob, target, trigger)) {
      reactions.apply(profile.reaction(), mob, target, mayAffect);
    }
  }

  boolean guardsProjectile(Mob mob) {
    return reactions.guardsProjectile(mob);
  }

  Optional<Cast> prepare(Mob mob, Player target) {
    var profile = MobMoveProfiles.find(mob.getType());
    if (profile == null
        || mob.getLocation().distanceSquared(requireNonNull(target.getLocation())) > 144
        || !mob.hasLineOfSight(target)) {
      return Optional.empty();
    }
    var special = profile.special();
    if (!inRange(special, mob, target)) return Optional.empty();
    return Optional.of(
        new Cast(special, MobMoveGeometry.snapshot(special, mob, target), mob, target));
  }

  void warn(Cast cast) {
    MobMoveGeometry.warn(cast.mark());
    if (cast.special() == Special.BOUNCING_RING) {
      bounce(cast.mob());
      context
          .scheduler()
          .runOnMainThreadLater(
              Duration.ofMillis(500), () -> repeatMove(cast, cast.mob(), () -> bounce(cast.mob())));
    }
    if (cast.special() == Special.FUSE_FEINT) {
      var origin = cast.mark().origin();
      origin.getWorld().playSound(origin, Sound.ENTITY_CREEPER_PRIMED, 0.75f, 1.1f);
    }
  }

  void resolve(Cast cast, Mob mob, Predicate<Player> mayAffect) {
    switch (cast.mark().shape()) {
      case AIM, FAN, GROUND_AIM -> fire(cast, mob);
      default -> resolveAtMark(cast, mob, mayAffect);
    }
  }

  private void fire(Cast cast, Mob mob) {
    var mark = cast.mark();
    var aim = new Aim(mark.origin(), mark.end());
    switch (cast.special()) {
      case ARROW_FAN -> {
        MobMoveProjectiles.arrow(mob, aim, -0.20, false);
        MobMoveProjectiles.arrow(mob, aim, 0, false);
        MobMoveProjectiles.arrow(mob, aim, 0.20, false);
      }
      case PIERCING_BOLT -> MobMoveProjectiles.arrow(mob, aim, 0, true);
      case CROSSBOW_BURST -> burst(cast, mob, () -> MobMoveProjectiles.arrow(mob, aim, 0, false));
      case FIREBALL_BURST ->
          burst(cast, mob, () -> MobMoveProjectiles.fireball(mob, aim, 0, false));
      case FIREBALL_STRIKE -> MobMoveProjectiles.fireball(mob, aim, 0, true);
      case PIGLIN_THROW -> MobMoveProjectiles.throwItem(mob, aim);
      default -> throw new IllegalArgumentException("Not a projectile move: " + cast.special());
    }
  }

  private static void resolveAtMark(Cast cast, Mob mob, Predicate<Player> mayAffect) {
    var mark = cast.mark();
    switch (cast.special()) {
      case BLINK_BEHIND -> MobReactions.move(mob, mark.end());
      case UNWATCHED_RUSH -> {
        if (!MobReactions.watchedBy(mob, cast.target())) {
          moveAlong(mob, mark);
          affectPlayers(cast, mayAffect);
        }
      }
      case LEAP_LANDING, EMBER_LANDING -> {
        moveAlong(mob, mark);
        affectPlayers(cast, mayAffect);
      }
      case VENOM_DASH, WEAKENING_BURST, STONE_DART, SIDEWAYS_CHARGE, DASH_PAST -> {
        moveAlong(mob, mark);
        if (cast.special() == Special.DASH_PAST) mob.lookAt(cast.target());
        affectPlayers(cast, mayAffect);
      }
      case WIND_CHARGE, WEAKNESS_SPLASH -> {
        MobMoveGeometry.traceImpact(
            mark, cast.special() == Special.WIND_CHARGE ? Particle.GUST : Particle.WITCH);
        affectPlayers(cast, mayAffect);
      }
      case FUSE_FEINT -> {
        mark.center().getWorld().spawnParticle(Particle.POOF, mark.center(), 15, 1, 0.45, 1, 0.02);
        affectPlayers(cast, mayAffect);
      }
      default -> affectPlayers(cast, mayAffect);
    }
  }

  private void burst(Cast cast, Mob mob, Runnable shot) {
    shot.run();
    context
        .scheduler()
        .runOnMainThreadLater(Duration.ofMillis(150), () -> repeatMove(cast, mob, shot));
    context
        .scheduler()
        .runOnMainThreadLater(Duration.ofMillis(300), () -> repeatMove(cast, mob, shot));
  }

  private static void bounce(Mob mob) {
    MobReactions.shove(mob, new Vector(), 0, 0.28);
  }

  private static void repeatMove(Cast cast, Mob mob, Runnable move) {
    var level =
        mob.getPersistentDataContainer().getOrDefault(MobKeys.LEVEL, PersistentDataType.INTEGER, 0);
    var world = cast.mark().origin().getWorld();
    if (mob.isValid()
        && !mob.isDead()
        && level >= 50
        && world.equals(mob.getWorld())
        && world.equals(cast.target().getWorld())
        && cast.target().equals(mob.getTarget())) move.run();
  }

  private static boolean inRange(Special special, Mob mob, Player target) {
    var squared = mob.getLocation().distanceSquared(requireNonNull(target.getLocation()));
    return switch (special) {
      case TIDAL_WAKE -> mob.isInWater() && target.isInWater() && squared <= 49;
      case SHOVE_ARC, WITHER_SWEEP, FUSE_FEINT, BOUNCING_RING, STOMP -> squared <= 9;
      case LEAP_LANDING, EMBER_LANDING -> squared <= 4;
      case ARROW_FAN, PIERCING_BOLT, FIREBALL_BURST, FIREBALL_STRIKE, CROSSBOW_BURST -> true;
      default -> squared <= 49;
    };
  }

  private static void moveAlong(Mob mob, Mark mark) {
    MobReactions.advance(mob, mark.origin(), mark.end());
  }

  private static void affectPlayers(Cast cast, Predicate<Player> mayAffect) {
    var mark = cast.mark();
    var center = mark.center();
    for (var player : center.getWorld().getNearbyPlayers(center, 9)) {
      if (Humans.isHuman(player)
          && canBeAffected(cast, player)
          && mark.covers(player)
          && mayAffect.test(player)) {
        affectPlayer(cast, player);
      }
    }
  }

  private static boolean canBeAffected(Cast cast, Player player) {
    return !player.isDead()
        && (player.getGameMode() == GameMode.SURVIVAL || player.getGameMode() == GameMode.ADVENTURE)
        && (cast.special() != Special.TIDAL_WAKE || player.isInWater());
  }

  private static void affectPlayer(Cast cast, Player player) {
    var mark = cast.mark();
    var at = requireNonNull(player.getLocation());
    var away = MobReactions.heading(mark.center(), at);
    switch (cast.special()) {
      case DUST_PATCH -> effect(player, PotionEffectType.BLINDNESS);
      case FROST_PATCH -> effect(player, PotionEffectType.SLOWNESS);
      case POISON_CLOUD, VENOM_DASH -> effect(player, PotionEffectType.POISON);
      case WITHER_SWEEP -> effect(player, PotionEffectType.WITHER);
      case WEAKENING_BURST, WEAKNESS_SPLASH -> effect(player, PotionEffectType.WEAKNESS);
      case EMBER_LANDING -> player.setFireTicks(Math.max(40, player.getFireTicks()));
      case TIDAL_WAKE, BEAM_PUSH, UNWATCHED_RUSH ->
          MobReactions.shove(player, mark.forward(), 0.45, 0.09);
      case STONE_DART, SIDEWAYS_CHARGE, DASH_PAST -> {
        var left = MobReactions.left(mark.forward());
        var relative = at.toVector().subtract(mark.origin().toVector());
        MobReactions.shove(player, left, relative.dot(left) >= 0 ? 0.45 : -0.45, 0.12);
      }
      case STOMP -> MobReactions.shove(player, new Vector(), 0, 0.46);
      default -> MobReactions.shove(player, away, 0.45, 0.13);
    }
  }

  private static void effect(Player player, PotionEffectType type) {
    player.addPotionEffect(new PotionEffect(type, 40, 0));
  }
}
