package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellFlight;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/**
 * Skyfall (IV): the caster lifts off and truly flies for a few seconds, then glides slowly down,
 * safe from the fall. The flight always ends, however the caster leaves it ({@link SpellFlight}).
 * Refused in arenas and while already aloft.
 */
final class Skyfall implements Spell {

  /** The upward push that starts the flight, in blocks per tick. */
  private static final double LIFT = 0.8;

  private final SpellSettings.Skyfall settings;
  private final Toolbox tools;

  Skyfall(SpellSettings.Skyfall settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.SKYFALL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var refusal = tools.flight().refusal(caster);
    if (refusal.isPresent()) {
      return Result.err(CastProblem.refused(refusal.get()));
    }
    return Result.ok(() -> {
      caster.setVelocity(new Vector(0, LIFT, 0));
      tools
          .flight()
          .fly(
              caster,
              kind(),
              Duration.ofSeconds(settings.flightSeconds()),
              settings.glideSeconds());
      tools.fx().cast(kind(), Magic.at(caster));
    });
  }
}
