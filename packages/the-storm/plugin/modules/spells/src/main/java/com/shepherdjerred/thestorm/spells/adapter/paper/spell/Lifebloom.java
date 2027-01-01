package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Lifebloom (III): the caster and their allies around them (town members and their own pets)
 * regenerate for a while, and blossoms burst at each one's feet.
 */
final class Lifebloom implements Spell {

  private final SpellSettings.Allied settings;
  private final Toolbox tools;

  Lifebloom(SpellSettings.Allied settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.LIFEBLOOM;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      tools
          .allies()
          .around(caster, settings.radius())
          .forEach(ally -> {
            Magic.potion(
                ally,
                PotionEffectType.REGENERATION,
                settings.durationSeconds(),
                settings.amplifier());
            tools.fx().ring(kind(), ally.getLocation(), 0.8);
            tools.fx().burst(kind(), ally.getLocation().add(0, 0.3, 0), 12, 0.4);
          });
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }
}
