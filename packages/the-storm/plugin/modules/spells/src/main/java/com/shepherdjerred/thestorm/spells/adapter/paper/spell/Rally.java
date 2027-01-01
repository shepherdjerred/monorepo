package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Rally (II): the caster and their allies around them (town members and their own pets) gain speed
 * and strength for a while.
 */
final class Rally implements Spell {

  private final SpellSettings.Allied settings;
  private final Toolbox tools;

  Rally(SpellSettings.Allied settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.RALLY;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var seconds = settings.durationSeconds();
    var amplifier = settings.amplifier();
    return Result.ok(() -> {
      tools
          .allies()
          .around(caster, settings.radius())
          .forEach(ally -> {
            Magic.potion(ally, PotionEffectType.SPEED, seconds, amplifier);
            Magic.potion(ally, PotionEffectType.STRENGTH, seconds, amplifier);
            tools.fx().burst(kind(), Magic.chest(ally), 10, 0.4);
          });
      tools.fx().ring(kind(), Magic.at(caster), settings.radius());
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }
}
