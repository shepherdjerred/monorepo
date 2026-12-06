// Ported from libraryaddict's Red Warfare
// (redwarfare-core/src/me/libraryaddict/core/damage/AttackType.java and
// redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/SearchAndDestroy.java); see
// packages/the-storm/NOTICE.
package com.shepherdjerred.thestorm.rwf.domain.combat;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * A kind of damage and how the rules treat it. {@code %Killed%} and {@code %Killer%} in the death
 * message are filled in by the adapter.
 *
 * @param name the name shown in combat logs
 * @param deathMessage the death message template
 * @param flags how the damage behaves
 */
public record AttackType(String name, String deathMessage, Set<Flag> flags) {

  /** How a kind of damage behaves. */
  public enum Flag {
    /** Fire protection applies. */
    BURN,
    /** Blast protection applies; knockback is applied even inside the hit window. */
    EXPLOSION,
    /** Feather falling applies; armor and the hit window are ignored. */
    FALL,
    /** The victim is set on fire (implies {@link #BURN}). */
    FIRE,
    /** Armor and Protection do nothing. */
    IGNORE_ARMOR,
    /** The hit window does not apply. */
    IGNORE_RATE,
    /** The victim dies whatever their health. */
    INSTANT_DEATH,
    /** No knockback. */
    NO_KNOCKBACK,
    /** Sword enchantments and the extra-damage rule apply. */
    MELEE,
    /** Projectile protection applies. */
    PROJECTILE,
  }

  /** Red Warfare: standing outside the map's square border, two damage a second. */
  public static final AttackType BORDER =
      of("Border", RwfCopy.deathBorder(), Flag.IGNORE_ARMOR, Flag.NO_KNOCKBACK);

  public static final AttackType CACTUS = of("Cactus", RwfCopy.deathCactus(), Flag.NO_KNOCKBACK);
  public static final AttackType DAMAGE_POTION =
      of("Damage Potion", RwfCopy.deathDamagePotion(), Flag.NO_KNOCKBACK);
  public static final AttackType DRAGON_BREATH =
      of("Dragon Breath", RwfCopy.deathDragonBreath(), Flag.NO_KNOCKBACK);
  public static final AttackType DROWNED =
      of("Drowned", RwfCopy.deathDrowned(), Flag.IGNORE_ARMOR, Flag.NO_KNOCKBACK);
  public static final AttackType EXPLOSION =
      of("Explosion", RwfCopy.deathExplosion(), Flag.EXPLOSION);
  public static final AttackType FALL =
      of("Fall", RwfCopy.deathFall(), Flag.FALL, Flag.NO_KNOCKBACK);
  public static final AttackType FALL_PUSHED =
      of("Pushed Fall", RwfCopy.deathFallPushed(), Flag.FALL, Flag.NO_KNOCKBACK);
  public static final AttackType FALL_SHOT =
      of("Shot Fall", RwfCopy.deathFallShot(), Flag.FALL, Flag.NO_KNOCKBACK);
  public static final AttackType FALLING_BLOCK = of("Falling Block", RwfCopy.deathFallingBlock());
  public static final AttackType FIRE =
      of("Direct Fire", RwfCopy.deathFire(), Flag.NO_KNOCKBACK, Flag.BURN);
  public static final AttackType FIRE_ASPECT =
      of("Fire Aspect", RwfCopy.deathFireAspect(), Flag.FIRE, Flag.NO_KNOCKBACK, Flag.IGNORE_ARMOR);
  public static final AttackType FIRE_BOW =
      of("Fire Bow", RwfCopy.deathFireBow(), Flag.FIRE, Flag.NO_KNOCKBACK, Flag.IGNORE_ARMOR);
  public static final AttackType FIRE_TICK =
      of("Fire Tick", RwfCopy.deathFireTick(), Flag.NO_KNOCKBACK, Flag.FIRE, Flag.IGNORE_ARMOR);
  public static final AttackType FISHING_HOOK = of("Fishing Hook", RwfCopy.deathFishingHook());
  public static final AttackType FLY_INTO_WALL =
      of("Flew into Wall", RwfCopy.deathFlyIntoWall(), Flag.NO_KNOCKBACK);
  public static final AttackType LAVA =
      of("Lava", RwfCopy.deathLava(), Flag.NO_KNOCKBACK, Flag.BURN);
  public static final AttackType LIGHTNING =
      of("Lightning", RwfCopy.deathLightning(), Flag.NO_KNOCKBACK);
  public static final AttackType MAGMA =
      of("Magma", RwfCopy.deathMagma(), Flag.NO_KNOCKBACK, Flag.BURN);
  public static final AttackType MELEE = of("Melee", RwfCopy.deathMelee(), Flag.MELEE);
  public static final AttackType MELTING = of("Melting", RwfCopy.deathMelting(), Flag.NO_KNOCKBACK);
  public static final AttackType POISON =
      of("Poison", RwfCopy.deathPoison(), Flag.IGNORE_ARMOR, Flag.NO_KNOCKBACK);
  public static final AttackType PROJECTILE =
      of("Projectile", RwfCopy.deathProjectile(), Flag.PROJECTILE);
  public static final AttackType QUIT =
      of("Quit", RwfCopy.deathQuit(), Flag.INSTANT_DEATH, Flag.NO_KNOCKBACK);
  public static final AttackType STARVATION =
      of("Starvation", RwfCopy.deathStarvation(), Flag.IGNORE_ARMOR, Flag.NO_KNOCKBACK);
  public static final AttackType SUFFOCATION =
      of("Suffocation", RwfCopy.deathSuffocation(), Flag.NO_KNOCKBACK);
  public static final AttackType SUICIDE =
      of("Suicide", RwfCopy.deathSuicide(), Flag.INSTANT_DEATH, Flag.NO_KNOCKBACK);
  public static final AttackType SUICIDE_ASSISTED =
      of("Assisted Suicide", RwfCopy.deathSuicideAssisted(), Flag.INSTANT_DEATH, Flag.NO_KNOCKBACK);
  public static final AttackType THORNS = of("Thorns", RwfCopy.deathThorns(), Flag.NO_KNOCKBACK);
  public static final AttackType UNKNOWN = of("Unknown", RwfCopy.deathUnknown(), Flag.NO_KNOCKBACK);
  public static final AttackType VOID =
      of("Void", RwfCopy.deathVoidFall(), Flag.IGNORE_ARMOR, Flag.NO_KNOCKBACK, Flag.IGNORE_RATE);
  public static final AttackType VOID_PUSHED =
      of(
          "Void Pushed",
          RwfCopy.deathVoidPushed(),
          Flag.IGNORE_ARMOR,
          Flag.NO_KNOCKBACK,
          Flag.IGNORE_RATE);
  public static final AttackType VOID_SHOT =
      of(
          "Void Shot",
          RwfCopy.deathVoidShot(),
          Flag.IGNORE_ARMOR,
          Flag.NO_KNOCKBACK,
          Flag.IGNORE_RATE);
  public static final AttackType WITHER_POISON =
      of("Wither Poison", RwfCopy.deathWitherPoison(), Flag.NO_KNOCKBACK);

  /** Search and Destroy: a team's own bomb went off. */
  public static final AttackType BOMB_EXPLODE =
      of("Bomb Exploded", RwfCopy.deathBombExplode(), Flag.INSTANT_DEATH);

  /** Search and Destroy: the end-of-game poison. */
  public static final AttackType END_OF_GAME =
      of("End of Game", RwfCopy.deathEndOfGame(), Flag.IGNORE_ARMOR, Flag.NO_KNOCKBACK);

  /** Every attack type, for lookups by name. */
  public static final List<AttackType> ALL =
      List.of(
          BORDER,
          CACTUS,
          DAMAGE_POTION,
          DRAGON_BREATH,
          DROWNED,
          EXPLOSION,
          FALL,
          FALL_PUSHED,
          FALL_SHOT,
          FALLING_BLOCK,
          FIRE,
          FIRE_ASPECT,
          FIRE_BOW,
          FIRE_TICK,
          FISHING_HOOK,
          FLY_INTO_WALL,
          LAVA,
          LIGHTNING,
          MAGMA,
          MELEE,
          MELTING,
          POISON,
          PROJECTILE,
          QUIT,
          STARVATION,
          SUFFOCATION,
          SUICIDE,
          SUICIDE_ASSISTED,
          THORNS,
          UNKNOWN,
          VOID,
          VOID_PUSHED,
          VOID_SHOT,
          WITHER_POISON,
          BOMB_EXPLODE,
          END_OF_GAME);

  public AttackType {
    if (name.isBlank() || deathMessage.isBlank()) {
      throw new IllegalArgumentException("attack type needs a name and a death message");
    }
    var all = EnumSet.noneOf(Flag.class);
    all.addAll(flags);
    // The original's setFall also ignored armor and the hit window; setFire also burned.
    if (all.contains(Flag.FALL)) {
      all.add(Flag.IGNORE_ARMOR);
      all.add(Flag.IGNORE_RATE);
    }
    if (all.contains(Flag.FIRE)) {
      all.add(Flag.BURN);
    }
    flags = Set.copyOf(all);
  }

  private static AttackType of(String name, String deathMessage, Flag... flags) {
    return new AttackType(name, deathMessage, Set.of(flags));
  }

  /**
   * How a fall into the void is credited: to whoever last hit the victim on their way down, shot or
   * pushed, as the original's "Fall" condition did; to nobody if nobody did.
   *
   * @param lastHit how the attacker who last hit the victim did it, if one did
   */
  public static AttackType intoVoid(Optional<AttackType> lastHit) {
    return lastHit.map(hit -> hit.has(Flag.PROJECTILE) ? VOID_SHOT : VOID_PUSHED).orElse(VOID);
  }

  public boolean has(Flag flag) {
    return flags.contains(flag);
  }

  public boolean knockback() {
    return !has(Flag.NO_KNOCKBACK);
  }
}
