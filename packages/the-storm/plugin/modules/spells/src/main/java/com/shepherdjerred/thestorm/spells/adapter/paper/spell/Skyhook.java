package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import org.bukkit.entity.Player;

/**
 * Skyhook (II): a grapple line catches the block the caster looks at and yanks them toward it. The
 * landing does not hurt. It moves only the caster.
 */
final class Skyhook implements Spell {

  /** A little lift, so the yank clears the ground it starts from. */
  private static final double LIFT = 0.3;

  /** How long the soft landing lasts at most. */
  private static final Duration FEATHER_FALL = Duration.ofSeconds(10);

  private final SpellSettings.Grapple settings;
  private final Toolbox tools;

  Skyhook(SpellSettings.Grapple settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SKYHOOK;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var hit = tools.targets().blockInSight(caster, settings.range());
    if (hit.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var anchor = hit.get().getHitPosition().toLocation(caster.getWorld());
    return Result.ok(() -> {
      var eye = caster.getEyeLocation();
      var yank =
          Magic.vec(anchor)
              .minus(Magic.vec(eye))
              .normalized()
              .times(settings.strength())
              .plus(Vec3.UP.times(LIFT));
      caster.setVelocity(Magic.vector(yank));
      tools.state().featherFall().start(caster.getUniqueId(), FEATHER_FALL, tools.time().instant());
      tools.fx().line(kind(), eye, anchor);
      tools.fx().sound(kind(), Magic.at(caster));
    });
  }
}
