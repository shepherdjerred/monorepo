package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.AttributeTimers;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;

/**
 * Pixie (II): the caster shrinks for a while: they fit through one-block gaps and are harder to
 * hit. The size change is a timed, transient modifier, gone when it ends, when they leave or die,
 * and at shutdown.
 */
final class Pixie implements Spell {

  private final SpellSettings.Shrink settings;
  private final Toolbox tools;

  Pixie(SpellSettings.Shrink settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.PIXIE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      tools
          .lasting()
          .modifiers()
          .apply(
              caster,
              kind(),
              new AttributeTimers.Change(
                  Attribute.SCALE,
                  settings.scale() - 1,
                  AttributeModifier.Operation.MULTIPLY_SCALAR_1),
              Duration.ofSeconds(settings.durationSeconds()));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }
}
