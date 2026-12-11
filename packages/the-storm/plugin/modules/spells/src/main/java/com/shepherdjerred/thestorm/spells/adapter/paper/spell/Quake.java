package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;

/**
 * Quake (II): the caster stamps the ground; every creature around them they may harm takes damage
 * and is bounced into the air. It moves no blocks.
 */
final class Quake implements Spell {

  private final SpellSettings.Quake settings;
  private final Toolbox tools;

  Quake(SpellSettings.Quake settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.QUAKE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creaturesAround(tools, caster, settings.radius())
        .map(creatures ->
            () -> {
              var centre = Magic.at(caster);
              for (var creature : creatures) {
                var bounce = creature.getVelocity().setY(settings.lift());
                var blow = Harm.Blow.none().withDamage(settings.damage()).withVelocity(bounce);
                if (tools.harm().strike(caster, creature, blow)) {
                  tools.fx().burst(kind(), creature.getLocation(), 8, 0.4);
                }
              }
              tools.fx().ring(kind(), centre, settings.radius());
              tools.fx().sound(kind(), centre);
            });
  }
}
