package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;

/** Moves loose items and experience to the caster on land where they may build. */
final class Magnet implements Spell {

  private final SpellSettings.Radius settings;
  private final Toolbox tools;

  Magnet(SpellSettings.Radius settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.MAGNET;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var feet = Magic.at(caster);
    var denial = tools.guard().denial(caster, ProtectedAction.BUILD, feet);
    if (denial.isPresent()) {
      return Result.err(new CastProblem.Protected(denial.get()));
    }
    var targets = LooseTargets.nearby(tools, caster, settings.radius(), entity -> true);
    return Result.ok(() -> {
      targets.forEach(item -> item.teleport(feet));
      tools.fx().cast(kind(), feet);
    });
  }
}
