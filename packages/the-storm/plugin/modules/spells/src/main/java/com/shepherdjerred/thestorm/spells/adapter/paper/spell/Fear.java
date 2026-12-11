package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;

/**
 * Fear (II): the hostile monsters the caster can see around them flee from the caster for a few
 * seconds and cannot pick a target. Creepers stop fusing.
 */
final class Fear implements Spell {

  private final SpellSettings.Sway settings;
  private final Toolbox tools;

  Fear(SpellSettings.Sway settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.FEAR;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Holds.hostilesAround(
        tools, caster, settings, new Holds.Hold(kind(), tools.mobs()::flee));
  }
}
