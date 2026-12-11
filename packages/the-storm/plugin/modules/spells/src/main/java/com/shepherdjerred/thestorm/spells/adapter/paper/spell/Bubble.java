package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Air Bubble (I): refills the air of the caster and their allies around them (town members and
 * their own pets) and gives them water breathing for a while. It only helps, so it reaches allies
 * wherever they stand.
 */
final class Bubble implements Spell {

  private final SpellSettings.Allied settings;
  private final Toolbox tools;

  Bubble(SpellSettings.Allied settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.BUBBLE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var allies = tools.allies().around(caster, settings.radius());
    return Result.ok(() -> {
      for (var ally : allies) {
        ally.setRemainingAir(ally.getMaximumAir());
        Magic.potion(
            ally,
            PotionEffectType.WATER_BREATHING,
            settings.durationSeconds(),
            settings.amplifier());
        tools.fx().burst(kind(), Magic.chest(ally), 12, 0.4);
      }
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }
}
