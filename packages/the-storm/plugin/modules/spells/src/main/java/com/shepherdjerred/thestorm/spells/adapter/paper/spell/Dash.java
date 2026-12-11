package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Teleports;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Footing;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/** Dashes to a safe spot at ground level without passing through solid blocks. */
final class Dash implements Spell {

  private static final double COLLISION_STEP = 0.25;

  private final SpellSettings.Range settings;
  private final Toolbox tools;

  Dash(SpellSettings.Range settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.DASH;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var forward = Magic.vector(Vec3.facing(at.getYaw(), 0).times(settings.range()));
    var wanted = at.clone().add(forward);
    if (!clear(caster, forward)) {
      return Result.err(CastProblem.refused(new Refusal.NoSafeSpot()));
    }
    return tools
        .guard()
        .denial(caster, ProtectedAction.TELEPORT_INTO, wanted)
        .<Result<Effect, CastProblem>>map(reason -> Result.err(new CastProblem.Protected(reason)))
        .orElseGet(() -> Result.ok(Magic.teleportEffect(kind(), tools, caster, wanted)));
  }

  /** Keep the whole body clear and the feet supported for the full five blocks. */
  private static boolean clear(Player caster, Vector forward) {
    var start = Magic.at(caster);
    var probe = Teleports.probe(start.getWorld());
    var steps = (int) Math.ceil(forward.length() / COLLISION_STEP);
    var body = caster.getBoundingBox();
    for (var i = 1; i <= steps; i++) {
      var offset = forward.clone().multiply((double) i / steps);
      var feet = Aim.pos(start.clone().add(offset).getBlock());
      if (probe.at(feet.below()) != Footing.SOLID
          || probe.at(feet) != Footing.OPEN
          || probe.at(feet.offset(0, 1, 0)) != Footing.OPEN
          || caster.wouldCollideUsing(body.clone().shift(offset))) {
        return false;
      }
    }
    // A fluid next to the landing block can touch the body without a solid collision.
    return Teleports.clearBody(start.getWorld(), body.shift(forward));
  }
}
