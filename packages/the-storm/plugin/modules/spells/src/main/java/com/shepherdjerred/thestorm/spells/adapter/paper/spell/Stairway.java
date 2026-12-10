package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Facing;
import com.shepherdjerred.thestorm.spells.domain.geometry.Shapes;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * Stairway (II): temporary stone treads climb ahead of the caster, one block up for each block
 * forward, for a while. Treads fill only open space where the caster may build; a tread blocked by
 * terrain or a creature is skipped, and every tread reverts.
 */
final class Stairway implements Spell {

  private final SpellSettings.Stairway settings;
  private final Toolbox tools;
  private final Material material;

  Stairway(SpellSettings.Stairway settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.material =
        PaperNames.solid(settings.material())
            .orElseThrow(
                () -> new IllegalStateException("stairway material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.STAIRWAY;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var facing = Facing.fromYaw(at.getYaw());
    var first = Aim.pos(at.getBlock()).offset(facing.dx(), 0, facing.dz());
    var treads = Aim.blocks(caster.getWorld(), Shapes.stairs(first, facing, settings.steps()));
    return Aim.buildable(tools, caster, treads, Replaceability.Mode.OPEN_SPACE)
        .map(blocks ->
            Raise.blocks(
                tools,
                kind(),
                blocks,
                new Raise.Plan(
                    material.createBlockData(),
                    Duration.ofSeconds(settings.durationSeconds()),
                    caster::isOnline,
                    at)));
  }
}
