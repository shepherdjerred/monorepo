package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Flame Wreath (III): for a while, the caster's melee hits set their victim alight, and whatever
 * hits the caster in melee catches fire, wherever the caster may harm it.
 */
final class FlameWreath implements Spell {

  private final SpellSettings.Wreath settings;
  private final Toolbox tools;

  FlameWreath(SpellSettings.Wreath settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.FLAMEWREATH;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      var id = caster.getUniqueId();
      var fire = Magic.ticks(settings.fireSeconds());
      tools
          .state()
          .buffs()
          .grant(
              new Buffs.Buff(
                  id,
                  id,
                  kind().id(),
                  List.of(new Buffs.Hook.Reflect(0, fire), new Buffs.Hook.Ignite(fire)),
                  tools.time().instant().plus(Duration.ofSeconds(settings.durationSeconds()))));
      tools.fx().cast(kind(), Magic.chest(caster));
      tools.fx().ring(kind(), Magic.at(caster), 1.2);
    });
  }
}
