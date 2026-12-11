package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.List;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/** The same duration and strength of one or more potions, applied to the caster. */
record SelfPotions(
    SpellKind kind, SpellSettings.Buff settings, List<PotionEffectType> effects, Toolbox tools)
    implements Spell {

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      effects.forEach(
          type -> Magic.potion(caster, type, settings.durationSeconds(), settings.amplifier()));
      tools.fx().cast(kind, Magic.at(caster));
    });
  }
}
