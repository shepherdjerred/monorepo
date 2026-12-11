package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import java.util.Objects;
import org.bukkit.Location;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/**
 * Mist (II): a bank of fog settles where the caster stands. Every second, everyone else inside it
 * whom the caster may affect is blinded, monsters there lose track of the caster, and the caster is
 * invisible while they stay inside.
 */
final class Mist implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  /** The caster's invisibility outlasts each pulse a little, so it does not flicker. */
  private static final int VEIL_TICKS = 30;

  private final SpellSettings.Mist settings;
  private final Toolbox tools;

  Mist(SpellSettings.Mist settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.MIST;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    return Result.ok(() -> {
      tools
          .lasting()
          .auras()
          .fixed(
              caster,
              centre,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, at, index) -> fog(owner, at));
      tools.fx().sound(kind(), centre);
    });
  }

  private void fog(Player caster, Location centre) {
    tools
        .fx()
        .burst(kind(), centre, (int) Math.ceil(settings.radius() * 16), settings.radius() / 2);
    var blind =
        Harm.Blow.none()
            .withPotion(PotionEffectType.BLINDNESS, Magic.ticks(settings.blindSeconds()), 0)
            .then(blinded -> {
              if (blinded instanceof Mob mob && Objects.equals(mob.getTarget(), caster)) {
                mob.setTarget(null);
              }
            });
    for (var creature :
        tools.lasting().auras().inside(caster, centre, settings.radius(), Targets.Mode.EFFECT)) {
      tools.harm().strike(caster, creature, blind);
    }
    if (Magic.at(caster).distance(centre) <= settings.radius()) {
      caster.addPotionEffect(
          new PotionEffect(PotionEffectType.INVISIBILITY, VEIL_TICKS, 0, false, false, true));
    }
  }
}
