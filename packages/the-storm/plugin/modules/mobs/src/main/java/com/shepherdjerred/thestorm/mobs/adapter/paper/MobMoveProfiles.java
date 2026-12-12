package com.shepherdjerred.thestorm.mobs.adapter.paper;

import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoveGeometry.Shape;
import com.shepherdjerred.thestorm.mobs.adapter.paper.MobMoves.Trigger;
import java.util.Map;
import org.bukkit.entity.EntityType;
import org.jspecify.annotations.Nullable;

/** Two distinct moves for each species that can acquire a wilderness level. */
final class MobMoveProfiles {

  enum Reaction {
    LUNGE(Trigger.RETREAT),
    SAND_SPRINT(Trigger.INCOMING_MELEE, Trigger.INCOMING_PROJECTILE),
    DIVE(Trigger.INCOMING_PROJECTILE),
    SIDESTEP(Trigger.CLOSE),
    BACK_OFF(Trigger.OUTGOING_PROJECTILE),
    WATER_GUARD(Trigger.INCOMING_PROJECTILE),
    FOLLOW_UP(Trigger.BLOCKED_OUTGOING),
    BRACE(Trigger.INCOMING_MELEE),
    POUNCE(Trigger.INCOMING_MELEE),
    RETREAT(Trigger.OUTGOING_MELEE),
    RECOIL(Trigger.TICK, Trigger.BLOCKED_OUTGOING),
    BLINK_SIDEWAYS(Trigger.INCOMING_MELEE),
    CIRCLE(Trigger.MISSED_APPROACH),
    STONE_SPRINT(Trigger.INCOMING_MELEE, Trigger.INCOMING_PROJECTILE),
    COUNTER_BOUNCE(Trigger.INCOMING_MELEE, Trigger.INCOMING_PROJECTILE),
    EVADE_WATER(Trigger.INCOMING_MELEE, Trigger.INCOMING_PROJECTILE),
    RISE(Trigger.INCOMING_PROJECTILE),
    DRIFT(Trigger.REFLECTED_PROJECTILE),
    BACK_FROM_BEAM(Trigger.TARGET_LOST_SIGHT),
    WIND_HOP(Trigger.BLOCKED_INCOMING, Trigger.BLOCKED_OUTGOING),
    UNWATCHED_SPRINT(Trigger.TICK),
    CHARGE_SHOVE(Trigger.CHARGED_MELEE),
    RAGE_LUNGE(Trigger.INCOMING_MELEE),
    GUARD_STEP(Trigger.INCOMING_MELEE),
    MOBILIZE(Trigger.INCOMING_PROJECTILE),
    STRAFE(Trigger.BLOCKED_OUTGOING),
    WITCH_RETREAT(Trigger.CLOSE);

    private final Trigger primary;
    private final @Nullable Trigger alternate;

    Reaction(Trigger primary) {
      this(primary, null);
    }

    Reaction(Trigger primary, @Nullable Trigger alternate) {
      this.primary = primary;
      this.alternate = alternate;
    }

    boolean accepts(Trigger trigger) {
      return trigger == primary || trigger == alternate;
    }
  }

  enum Special {
    SHOVE_ARC(Shape.ARC),
    DUST_PATCH(Shape.RING),
    TIDAL_WAKE(Shape.LINE),
    ARROW_FAN(Shape.FAN),
    FROST_PATCH(Shape.RING),
    POISON_CLOUD(Shape.RING),
    PIERCING_BOLT(Shape.AIM),
    WITHER_SWEEP(Shape.ARC),
    LEAP_LANDING(Shape.RING),
    VENOM_DASH(Shape.LINE),
    FUSE_FEINT(Shape.SELF_RING),
    BLINK_BEHIND(Shape.DESTINATION),
    WEAKENING_BURST(Shape.LINE),
    STONE_DART(Shape.LINE),
    BOUNCING_RING(Shape.SELF_RING),
    EMBER_LANDING(Shape.RING),
    FIREBALL_BURST(Shape.AIM),
    FIREBALL_STRIKE(Shape.GROUND_AIM),
    BEAM_PUSH(Shape.LINE),
    WIND_CHARGE(Shape.RING),
    UNWATCHED_RUSH(Shape.LINE),
    SIDEWAYS_CHARGE(Shape.LINE),
    STOMP(Shape.SELF_RING),
    PIGLIN_THROW(Shape.GROUND_AIM),
    DASH_PAST(Shape.LINE),
    CROSSBOW_BURST(Shape.AIM),
    WEAKNESS_SPLASH(Shape.RING);

    private final Shape shape;

    Special(Shape shape) {
      this.shape = shape;
    }

    Shape shape() {
      return shape;
    }
  }

  record Profile(Reaction reaction, Special special) {}

  private static final Map<EntityType, Profile> PROFILES =
      Map.ofEntries(
          row(EntityType.ZOMBIE, Reaction.LUNGE, Special.SHOVE_ARC),
          row(EntityType.HUSK, Reaction.SAND_SPRINT, Special.DUST_PATCH),
          row(EntityType.DROWNED, Reaction.DIVE, Special.TIDAL_WAKE),
          row(EntityType.SKELETON, Reaction.SIDESTEP, Special.ARROW_FAN),
          row(EntityType.STRAY, Reaction.BACK_OFF, Special.FROST_PATCH),
          row(EntityType.BOGGED, Reaction.WATER_GUARD, Special.POISON_CLOUD),
          row(EntityType.PARCHED, Reaction.FOLLOW_UP, Special.PIERCING_BOLT),
          row(EntityType.WITHER_SKELETON, Reaction.BRACE, Special.WITHER_SWEEP),
          row(EntityType.SPIDER, Reaction.POUNCE, Special.LEAP_LANDING),
          row(EntityType.CAVE_SPIDER, Reaction.RETREAT, Special.VENOM_DASH),
          row(EntityType.CREEPER, Reaction.RECOIL, Special.FUSE_FEINT),
          row(EntityType.ENDERMAN, Reaction.BLINK_SIDEWAYS, Special.BLINK_BEHIND),
          row(EntityType.ENDERMITE, Reaction.CIRCLE, Special.WEAKENING_BURST),
          row(EntityType.SILVERFISH, Reaction.STONE_SPRINT, Special.STONE_DART),
          row(EntityType.SLIME, Reaction.COUNTER_BOUNCE, Special.BOUNCING_RING),
          row(EntityType.MAGMA_CUBE, Reaction.EVADE_WATER, Special.EMBER_LANDING),
          row(EntityType.BLAZE, Reaction.RISE, Special.FIREBALL_BURST),
          row(EntityType.GHAST, Reaction.DRIFT, Special.FIREBALL_STRIKE),
          row(EntityType.GUARDIAN, Reaction.BACK_FROM_BEAM, Special.BEAM_PUSH),
          row(EntityType.BREEZE, Reaction.WIND_HOP, Special.WIND_CHARGE),
          row(EntityType.CREAKING, Reaction.UNWATCHED_SPRINT, Special.UNWATCHED_RUSH),
          row(EntityType.HOGLIN, Reaction.CHARGE_SHOVE, Special.SIDEWAYS_CHARGE),
          row(EntityType.ZOGLIN, Reaction.RAGE_LUNGE, Special.STOMP),
          row(EntityType.PIGLIN, Reaction.GUARD_STEP, Special.PIGLIN_THROW),
          row(EntityType.ZOMBIFIED_PIGLIN, Reaction.MOBILIZE, Special.DASH_PAST),
          row(EntityType.PILLAGER, Reaction.STRAFE, Special.CROSSBOW_BURST),
          row(EntityType.WITCH, Reaction.WITCH_RETREAT, Special.WEAKNESS_SPLASH));

  private MobMoveProfiles() {}

  static @Nullable Profile find(EntityType type) {
    return PROFILES.get(type);
  }

  static Map<EntityType, Profile> all() {
    return PROFILES;
  }

  private static Map.Entry<EntityType, Profile> row(
      EntityType type, Reaction reaction, Special special) {
    return Map.entry(type, new Profile(reaction, special));
  }
}
