package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.SpellProjectiles;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;

/** Pebble (I): flings a stone that hurts and knocks back what it hits. It breaks nothing. */
final class Pebble implements Spell {

  /** The knock's upward part, so a struck creature is lifted off its feet a little. */
  private static final double HOP = 0.25;

  private final SpellSettings.Pebble settings;
  private final Toolbox tools;

  Pebble(SpellSettings.Pebble settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.PEBBLE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    return Bolts.thrown(
        tools,
        caster,
        new SpellProjectiles.Shot(
            kind(),
            Snowball.class,
            Optional.of(Material.COBBLESTONE),
            settings.speed(),
            Bolts.LIFETIME,
            (target, heading) ->
                Harm.Blow.none()
                    .withDamage(settings.damage())
                    .withVelocity(heading.clone().multiply(settings.knockback()).setY(HOP)),
            SpellProjectiles.Wake.none()));
  }
}
