package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.AttributeTimers;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Barkskin (III): the caster's skin hardens for a while: Resistance, no knockback and Slowness. The
 * knockback resistance is a timed, transient modifier, gone when it ends, when they leave or die,
 * and at shutdown.
 */
final class Barkskin implements Spell {

  private final SpellSettings.Bark settings;
  private final Toolbox tools;

  Barkskin(SpellSettings.Bark settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.BARKSKIN;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var seconds = settings.durationSeconds();
    return Result.ok(() -> {
      Magic.potion(caster, PotionEffectType.RESISTANCE, seconds, settings.resistance());
      Magic.potion(caster, PotionEffectType.SLOWNESS, seconds, settings.slowness());
      tools
          .lasting()
          .modifiers()
          .apply(
              caster,
              kind(),
              new AttributeTimers.Change(
                  Attribute.KNOCKBACK_RESISTANCE,
                  settings.knockbackResistance(),
                  AttributeModifier.Operation.ADD_NUMBER),
              Duration.ofSeconds(seconds));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }
}
