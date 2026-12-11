package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;

/** Sparks deal twice their normal damage where rain is falling. */
final class Spark implements Spell {

  private final SpellSettings.Spark settings;
  private final Toolbox tools;

  Spark(SpellSettings.Spark settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SPARK;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Aim.creature(tools, caster, settings.range())
        .map(target ->
            () -> {
              var at = Magic.chest(target);
              var amount = settings.damage() * (StormCall.raining(target.getLocation()) ? 2 : 1);
              if (tools.harm().strike(caster, target, Harm.Blow.none().withDamage(amount))) {
                tools.fx().line(kind(), caster.getEyeLocation(), at);
                tools.fx().cast(kind(), at);
              }
            });
  }
}
