package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveProfiles.Reaction;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveProjectiles.Aim;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoves.Trigger;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.function.Predicate;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Tag;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;

/** Immediate, species-specific reactions. The combat listener admits each attempt. */
final class MobReactions {
  private static final NamespacedKey BRACE = new NamespacedKey("thestorm", "mob_knockback_brace");
  private final ModuleContext context;
  private final Map<Mob, Instant> projectileGuards = new WeakHashMap<>();

  MobReactions(ModuleContext context) {
    this.context = context;
  }

  static boolean ready(Reaction reaction, Mob mob, Player target, Trigger trigger) {
    if (!reaction.accepts(trigger)) return false;
    return switch (reaction) {
      case SAND_SPRINT -> standingOnSand(mob);
      case DIVE, WATER_GUARD -> mob.isInWater();
      case RETREAT -> target.hasPotionEffect(PotionEffectType.POISON);
      case RECOIL ->
          mob instanceof Creeper creeper
              && creeper.getFuseTicks() > 0
              && target.isBlocking()
              && mob.getLocation().distanceSquared(requireNonNull(target.getLocation())) <= 16;
      case STONE_SPRINT -> nearStone(mob);
      case COUNTER_BOUNCE -> mob.isOnGround();
      case EVADE_WATER -> target.isInWater();
      case UNWATCHED_SPRINT -> !watchedBy(mob, target);
      default -> true;
    };
  }

  void apply(Reaction reaction, Mob mob, Player target, Predicate<Player> mayAffect) {
    switch (reaction) {
      case SAND_SPRINT, STONE_SPRINT, UNWATCHED_SPRINT, MOBILIZE ->
          buff(mob, PotionEffectType.SPEED);
      case WATER_GUARD -> projectileGuards.put(mob, context.time().instant().plusSeconds(2));
      case FOLLOW_UP -> {
        var arrow =
            MobMoveProjectiles.arrow(
                mob, new Aim(mob.getEyeLocation(), target.getEyeLocation()), 0, false);
        arrow
            .getPersistentDataContainer()
            .set(
                MobMoveProjectiles.MINIMUM_LEVEL,
                org.bukkit.persistence.PersistentDataType.INTEGER,
                25);
      }
      case BRACE -> brace(mob);
      case RISE -> shove(mob, new Vector(), 0, 0.32);
      case BLINK_SIDEWAYS -> {
        var toward = heading(mob.getLocation(), requireNonNull(target.getLocation()));
        move(mob, mob.getLocation().add(left(toward).multiply(2)));
      }
      case CHARGE_SHOVE -> {
        if (mayAffect.test(target)) {
          shove(
              target, heading(mob.getLocation(), requireNonNull(target.getLocation())), 0.52, 0.14);
        }
      }
      default ->
          moveMob(reaction, mob, heading(mob.getLocation(), requireNonNull(target.getLocation())));
    }
  }

  private static void moveMob(Reaction reaction, Mob mob, Vector toward) {
    var away = toward.clone().multiply(-1);
    var sideways = left(toward);
    switch (reaction) {
      case LUNGE -> shove(mob, toward, 0.42, 0.10);
      case DIVE -> shove(mob, away, 0.20, -0.28);
      case SIDESTEP, STRAFE, DRIFT -> shove(mob, sideways, 0.35, 0.04);
      case BACK_OFF -> {
        shove(mob, away, 0.27, 0.03);
        buff(mob, PotionEffectType.SLOWNESS);
      }
      case POUNCE -> shove(mob, sideways, 0.32, 0.28);
      case RETREAT, BACK_FROM_BEAM, WITCH_RETREAT -> shove(mob, away, 0.35, 0.13);
      case RECOIL -> shove(mob, away, 0.42, 0.23);
      case CIRCLE -> shove(mob, sideways.add(toward.clone().multiply(0.4)), 0.34, 0.04);
      case COUNTER_BOUNCE -> shove(mob, toward, 0.26, 0.38);
      case EVADE_WATER -> shove(mob, away, 0.23, 0.39);
      case WIND_HOP -> shove(mob, sideways, 0.31, 0.33);
      case RAGE_LUNGE -> shove(mob, toward, 0.47, 0.14);
      case GUARD_STEP -> {
        shove(mob, away, 0.26, 0.05);
        buff(mob, PotionEffectType.RESISTANCE);
      }
      default -> throw new IllegalArgumentException("Not a movement reaction: " + reaction);
    }
  }

  boolean guardsProjectile(Mob mob) {
    var expiry = projectileGuards.get(mob);
    return expiry != null && context.time().instant().isBefore(expiry);
  }

  private void brace(Mob mob) {
    var resistance = mob.getAttribute(Attribute.KNOCKBACK_RESISTANCE);
    if (resistance == null) return;
    resistance.removeModifier(BRACE);
    resistance.addTransientModifier(
        new AttributeModifier(BRACE, 0.5, AttributeModifier.Operation.ADD_NUMBER));
    context
        .scheduler()
        .runOnMainThreadLater(Duration.ofSeconds(2), () -> resistance.removeModifier(BRACE));
  }

  static boolean watchedBy(Mob mob, Player target) {
    var towardMob = heading(requireNonNull(target.getLocation()), mob.getLocation());
    var facing = target.getEyeLocation().getDirection().setY(0);
    return facing.lengthSquared() > 0.001
        && facing.normalize().dot(towardMob) > 0.55
        && target.hasLineOfSight(mob);
  }

  private static boolean standingOnSand(Mob mob) {
    var type = mob.getLocation().subtract(0, 0.1, 0).getBlock().getType();
    return type == Material.SAND || type == Material.RED_SAND;
  }

  private static boolean nearStone(Mob mob) {
    var block = mob.getLocation().getBlock();
    for (var face :
        new BlockFace[] {
          BlockFace.DOWN, BlockFace.NORTH, BlockFace.EAST, BlockFace.SOUTH, BlockFace.WEST
        }) {
      if (Tag.BASE_STONE_OVERWORLD.isTagged(block.getRelative(face).getType())) return true;
    }
    return false;
  }

  static Vector heading(Location from, Location to) {
    var delta = to.toVector().subtract(from.toVector()).setY(0);
    return delta.lengthSquared() < 0.001 ? new Vector() : delta.normalize();
  }

  static Vector left(Vector direction) {
    return new Vector(-direction.getZ(), 0, direction.getX());
  }

  static void shove(LivingEntity entity, Vector heading, double speed, double rise) {
    entity.setVelocity(heading.clone().multiply(speed).setY(rise));
  }

  static void move(Mob mob, Location to) {
    var world = to.getWorld();
    if (!world.isChunkLoaded(to.getBlockX() >> 4, to.getBlockZ() >> 4)
        || !world.getWorldBorder().isInside(to)) {
      return;
    }
    var body = mob.getBoundingBox().shift(to.toVector().subtract(mob.getLocation().toVector()));
    if (!mob.wouldCollideUsing(body)) mob.teleport(to);
  }

  static void advance(Mob mob, Location from, Location to) {
    if (MobMoveGeometry.clear(from.clone().add(0, 0.75, 0), to.clone().add(0, 0.75, 0))) {
      move(mob, to);
    }
  }

  private static void buff(Mob mob, PotionEffectType effect) {
    mob.addPotionEffect(new PotionEffect(effect, 40, 0));
  }
}
