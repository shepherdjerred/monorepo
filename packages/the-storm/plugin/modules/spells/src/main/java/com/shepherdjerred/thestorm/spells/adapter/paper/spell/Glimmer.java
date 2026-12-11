package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Glimmer (I): a wisp of light follows the caster for a few minutes, lighting the air around them
 * so monsters cannot spawn in their wake. Each light is a short-lived temporary {@code LIGHT} block
 * in open air where the caster may build; it never replaces a plant or anything else.
 */
final class Glimmer implements Spell {

  private final SpellSettings.Glimmer settings;
  private final Toolbox tools;

  Glimmer(SpellSettings.Glimmer settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.GLIMMER;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      tools
          .lights()
          .follow(
              caster,
              Duration.ofSeconds(settings.durationSeconds()),
              settings.step(),
              Duration.ofSeconds(settings.lingerSeconds()));
      tools.fx().cast(kind(), caster.getEyeLocation());
    });
  }
}
