package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import org.bukkit.entity.Player;

/**
 * Phoenix (IV): for a long while, the next hit that would kill the caster instead leaves them at a
 * few hearts, wreathed in flame with fire resistance. Like a totem, but no totem is used, and it
 * saves them only once.
 */
final class Phoenix implements Spell {

  private final SpellSettings.Phoenix settings;
  private final Toolbox tools;

  Phoenix(SpellSettings.Phoenix settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.PHOENIX;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Result.ok(() -> {
      var id = caster.getUniqueId();
      var stand =
          new Buffs.Hook.LastStand(
              settings.health(),
              Magic.ticks(settings.fireSeconds()),
              Magic.ticks(settings.fireResistanceSeconds()));
      tools
          .state()
          .buffs()
          .grant(
              new Buffs.Buff(
                  id,
                  id,
                  kind().id(),
                  List.of(stand),
                  tools.time().instant().plus(Duration.ofSeconds(settings.durationSeconds()))));
      var chest = Magic.chest(caster);
      tools.fx().cast(kind(), chest);
      tools.fx().burst(kind(), chest, 40, 0.6);
      tools.fx().ring(kind(), Magic.at(caster), 1.5);
    });
  }
}
