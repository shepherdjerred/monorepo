package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;

/**
 * Lullaby (I): a soft tune; the hostile monsters the caster can see around them drop their target
 * and stand still for a few seconds, or until something hits them. They always wake up.
 */
final class Lullaby implements Spell {

  private final SpellSettings.Sway settings;
  private final Toolbox tools;

  Lullaby(SpellSettings.Sway settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.LULLABY;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Holds.hostilesAround(
        tools, caster, settings, new Holds.Hold(kind(), tools.mobs()::calm));
  }
}
