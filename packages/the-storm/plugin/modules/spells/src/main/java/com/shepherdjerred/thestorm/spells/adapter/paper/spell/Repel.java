package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Repel (III): for a while, arrows, tridents, fireballs and thrown things aimed at the caster
 * glance away. It moves only the projectiles, which keep their shooter.
 */
final class Repel implements Spell {

  private final SpellSettings.Timed settings;
  private final Toolbox tools;

  Repel(SpellSettings.Timed settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.REPEL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      var id = caster.getUniqueId();
      tools
          .state()
          .buffs()
          .grant(
              new Buffs.Buff(
                  id,
                  id,
                  kind().id(),
                  List.of(new Buffs.Hook.Deflect()),
                  tools.time().instant().plus(Duration.ofSeconds(settings.durationSeconds()))));
      tools.fx().cast(kind(), Magic.chest(caster));
    });
  }
}
