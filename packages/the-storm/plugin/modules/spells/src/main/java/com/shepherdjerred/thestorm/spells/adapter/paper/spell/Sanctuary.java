package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.Wards;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Sanctuary (IV): a zone where the caster stands in which, for a while, players cannot hurt one
 * another, hostile monsters are pushed out and cannot pick a target, and creepers cannot ignite. It
 * changes no blocks and only moves hostile monsters the caster may affect. One per caster; casting
 * again moves it.
 */
final class Sanctuary implements Spell {

  private final SpellSettings.Ward settings;
  private final Toolbox tools;

  Sanctuary(SpellSettings.Ward settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SANCTUARY;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    return Result.ok(() -> {
      tools
          .state()
          .sanctuaries()
          .raise(
              new Wards.Ward(
                  caster.getUniqueId(),
                  centre.getWorld().getKey().asString(),
                  Magic.vec(centre),
                  settings.radius(),
                  settings.pushStrength(),
                  tools.time().instant().plus(Duration.ofSeconds(settings.durationSeconds()))));
      tools.fx().sound(kind(), centre);
      tools.fx().ring(kind(), centre, settings.radius());
    });
  }
}
