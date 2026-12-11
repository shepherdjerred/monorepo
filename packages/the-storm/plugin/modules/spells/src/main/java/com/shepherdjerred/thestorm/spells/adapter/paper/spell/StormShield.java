package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Storm Shield (IV): a crackling shield of extra hearts (Absorption) for a while. When blows break
 * it, lightning lashes every hostile monster around the caster that they may harm. A shield that
 * fades or is drunk away with milk breaks nothing; the lightning is the caster's magic, never a
 * lightning strike, so it lights no fires.
 */
final class StormShield implements Spell {

  /** Four checks of the shield a second. */
  private static final Duration PULSE = Duration.ofMillis(250);

  private final SpellSettings.StormShield settings;
  private final Toolbox tools;

  StormShield(SpellSettings.StormShield settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.STORMSHIELD;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      Magic.potion(
          caster, PotionEffectType.ABSORPTION, settings.durationSeconds(), settings.amplifier());
      tools
          .lasting()
          .auras()
          .following(
              caster,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, at, index) -> watch(owner, at));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }

  /** Lashes out once the shield is broken; stands down if it is gone another way. */
  private void watch(Player caster, Location at) {
    if (!caster.hasPotionEffect(PotionEffectType.ABSORPTION)) {
      tools.lasting().auras().end(caster, kind());
      return;
    }
    if (caster.getAbsorptionAmount() > 0) {
      return;
    }
    tools.lasting().auras().end(caster, kind());
    var from = Magic.chest(caster);
    tools.lasting().auras().inside(caster, at, settings.radius(), Targets.Mode.DAMAGE).stream()
        .filter(Enemy.class::isInstance)
        .forEach(target -> {
          if (tools.harm().strike(caster, target, Harm.Blow.none().withDamage(settings.damage()))) {
            tools.fx().line(kind(), from, Magic.chest(target));
          }
        });
    tools.fx().ring(kind(), at, settings.radius());
    tools.fx().sound(kind(), at);
  }
}
