package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * Echo (II): the caster snaps back to where they stood a few seconds ago, if it is still safe (the
 * nearest safe spot close to it) and they may still enter that land. Position trails never cross
 * worlds or sessions, so Echo never does either.
 */
final class Echo implements Spell {

  private final SpellSettings.Echo settings;
  private final Toolbox tools;

  Echo(SpellSettings.Echo settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.ECHO;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var when = tools.time().instant().minus(Duration.ofSeconds(settings.secondsBack()));
    var sample =
        tools
            .state()
            .trails()
            .at(caster.getUniqueId(), when)
            .filter(found -> found.world().equals(caster.getWorld().getKey().asString()));
    if (sample.isEmpty()) {
      return Result.err(CastProblem.refused(new Refusal.NoEcho()));
    }
    var then = sample.get();
    var wanted =
        new Location(
            caster.getWorld(),
            then.position().x(),
            then.position().y(),
            then.position().z(),
            then.yaw(),
            then.pitch());
    return tools
        .teleports()
        .arrival(caster, wanted, settings.searchRadius())
        .map(destination -> Magic.teleportEffect(kind(), tools, caster, destination));
  }
}
