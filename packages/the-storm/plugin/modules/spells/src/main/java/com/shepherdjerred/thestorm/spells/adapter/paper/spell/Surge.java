package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Surge (II): like a riptide trident, the caster launches the way they look, but only from water or
 * while rain falls on them. The landing does not hurt. It moves only the caster.
 */
final class Surge implements Spell {

  /** How long the soft landing lasts at most. */
  private static final Duration FEATHER_FALL = Duration.ofSeconds(10);

  private final SpellSettings.Launch settings;
  private final Toolbox tools;

  Surge(SpellSettings.Launch settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SURGE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    if (!caster.isInWater() && !Sights.raining(at)) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetWaterOrRain()));
    }
    return Result.ok(() -> {
      var heading = Vec3.facing(at.getYaw(), at.getPitch()).times(settings.strength());
      caster.setVelocity(Magic.vector(heading));
      tools.state().featherFall().start(caster.getUniqueId(), FEATHER_FALL, tools.time().instant());
      tools.fx().cast(kind(), at);
    });
  }
}
