package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Whirlwind (IV): the caster spins for a few seconds, quick on their feet; every half second the
 * blades of wind hurt each creature around them that they may harm, sparing their allies.
 */
final class Whirlwind implements Spell {

  private static final Duration PULSE = Duration.ofMillis(500);

  private final SpellSettings.Whirlwind settings;
  private final Toolbox tools;

  Whirlwind(SpellSettings.Whirlwind settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.WHIRLWIND;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      Magic.potion(
          caster, PotionEffectType.SPEED, settings.durationSeconds(), settings.speedAmplifier());
      tools
          .lasting()
          .auras()
          .following(
              caster,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, at, index) -> spin(owner, at));
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }

  private void spin(Player caster, Location at) {
    tools.fx().ring(kind(), at.clone().add(0, 0.5, 0), settings.radius());
    var blow = Harm.Blow.none().withDamage(settings.damage());
    for (var target :
        tools.lasting().auras().inside(caster, at, settings.radius(), Targets.Mode.DAMAGE)) {
      if (!tools.allies().includes(caster, target)) {
        tools.harm().strike(caster, target, blow);
      }
    }
  }
}
