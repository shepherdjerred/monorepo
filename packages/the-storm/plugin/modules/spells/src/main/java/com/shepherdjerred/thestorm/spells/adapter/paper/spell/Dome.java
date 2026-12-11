package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * Dome (II): an emergency shelter; a temporary glass dome closes around the caster for a while. It
 * fills only open space where the caster may build, never where a creature stands, and always
 * reverts.
 */
final class Dome implements Spell {

  private final SpellSettings.Dome settings;
  private final Toolbox tools;
  private final Material material;

  Dome(SpellSettings.Dome settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.material =
        PaperNames.solid(settings.material())
            .orElseThrow(() -> new IllegalStateException("dome material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.DOME;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var centre = Magic.at(caster);
    var shell =
        Aim.blocks(caster.getWorld(), Shapes.shell(Aim.pos(centre.getBlock()), settings.radius()));
    return Aim.buildable(tools, caster, shell, Replaceability.Mode.OPEN_SPACE)
        .map(blocks ->
            Raise.blocks(
                tools,
                kind(),
                blocks,
                new Raise.Plan(
                    material.createBlockData(),
                    Duration.ofSeconds(settings.durationSeconds()),
                    caster::isOnline,
                    centre)));
  }
}
