package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.geometry.SoundingProbe;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/** Sounds the column below the caster without loading any other chunks. */
record Sounding(Toolbox tools) implements Spell {

  @Override
  public SpellKind kind() {
    return SpellKind.SOUNDING;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var world = at.getWorld();
    var depth =
        SoundingProbe.down(
            Math.min(at.getBlockY(), world.getMaxHeight()),
            world.getMinHeight(),
            y -> layer(world.getBlockAt(at.getBlockX(), y, at.getBlockZ())));
    var ground =
        depth.ground().isPresent()
            ? SpellsCopy.castSoundingDepth(depth.ground().getAsInt())
            : SpellsCopy.castSoundingNoGround();
    var bedrock =
        depth.bedrock().isPresent()
            ? SpellsCopy.castSoundingDepth(depth.bedrock().getAsInt())
            : SpellsCopy.castSoundingVoid(depth.worldFloor());
    return Result.ok(() -> {
      tools
          .say()
          .info(
              caster,
              SpellsCopy.castSounding(
                  ground,
                  bedrock,
                  depth.lava() ? SpellsCopy.castSoundingLava() : SpellsCopy.castSoundingDry()));
      tools.fx().cast(kind(), at);
    });
  }

  private static SoundingProbe.Layer layer(Block block) {
    return switch (block.getType()) {
      case BEDROCK -> SoundingProbe.Layer.BEDROCK;
      case LAVA -> SoundingProbe.Layer.LAVA;
      default -> block.getType().isSolid() ? SoundingProbe.Layer.GROUND : SoundingProbe.Layer.OPEN;
    };
  }
}
