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

/**
 * Static Field (III): for a while, every second a spark jumps from the caster to the nearest
 * hostile monster within reach that they may harm, hurting it more while rain falls on the caster.
 */
final class StaticField implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  private final SpellSettings.StaticField settings;
  private final Toolbox tools;

  StaticField(SpellSettings.StaticField settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.STATICFIELD;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      tools
          .lasting()
          .auras()
          .following(
              caster,
              new Auras.Aura(
                  kind(), settings.radius(), PULSE, Duration.ofSeconds(settings.durationSeconds())),
              (owner, at, index) -> spark(owner, at));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }

  private void spark(Player caster, Location centre) {
    var damage = Sights.raining(centre) ? settings.rainDamage() : settings.damage();
    tools.lasting().auras().inside(caster, centre, settings.radius(), Targets.Mode.DAMAGE).stream()
        .filter(Enemy.class::isInstance)
        .findFirst()
        .ifPresent(target -> {
          if (tools.harm().strike(caster, target, Harm.Blow.none().withDamage(damage))) {
            tools.fx().line(kind(), Magic.chest(caster), Magic.chest(target));
            tools.fx().sound(kind(), target.getLocation());
          }
        });
  }
}
