package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.spells.domain.geometry.PortalOpening;
import java.util.List;
import java.util.Optional;
import org.bukkit.Axis;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.Lightable;
import org.bukkit.block.data.Orientable;
import org.bukkit.block.data.Waterlogged;
import org.bukkit.entity.Player;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.world.PortalCreateEvent;

/** Lights only a fixture or complete obsidian frame. Does not create a fire block. */
record Kindle(SpellSettings.Range settings, Toolbox tools) implements Spell {

  @Override
  public SpellKind kind() {
    return SpellKind.KINDLE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var hit = tools.targets().blockInSight(caster, settings.range());
    var block = hit.map(trace -> trace.getHitBlock()).orElse(null);
    if (block != null) {
      var data = block.getBlockData().clone();
      if (fixture(block)
          && data instanceof Lightable light
          && !light.isLit()
          && !(data instanceof Waterlogged wet && wet.isWaterlogged())) {
        light.setLit(true);
        return ignite(caster, block, List.of(block), light);
      }
      var face = hit.map(trace -> trace.getHitBlockFace()).orElse(null);
      if (block.getType() == Material.OBSIDIAN && face != null) {
        return portal(caster, block, face);
      }
    }
    return Result.err(CastProblem.noTarget(SpellsCopy.targetUnlitInSight()));
  }

  private Result<Effect, CastProblem> portal(Player caster, Block frame, BlockFace face) {
    var world = frame.getWorld();
    if (world.getEnvironment() != World.Environment.NORMAL
        && world.getEnvironment() != World.Environment.NETHER) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetUnlitInSight()));
    }
    return nearbyOpening(frame, face)
        .<Result<Effect, CastProblem>>map(opening -> {
          var data = (Orientable) Material.NETHER_PORTAL.createBlockData();
          data.setAxis(opening.axis() == PortalOpening.Axis.X ? Axis.X : Axis.Z);
          return ignite(caster, frame, Aim.blocks(world, opening.interior()), data);
        })
        .orElseGet(() -> Result.err(CastProblem.noTarget(SpellsCopy.targetUnlitInSight())));
  }

  /** The exposed side of the clicked block need not point into the opening. */
  private static Optional<PortalOpening> nearbyOpening(Block frame, BlockFace hit) {
    var base = Aim.pos(frame);
    var world = frame.getWorld();
    for (var face :
        List.of(
            hit,
            BlockFace.UP,
            BlockFace.DOWN,
            BlockFace.NORTH,
            BlockFace.SOUTH,
            BlockFace.EAST,
            BlockFace.WEST)) {
      var seed = base.offset(face.getModX(), face.getModY(), face.getModZ());
      var opening = PortalOpening.find(seed, pos -> cell(world, pos));
      if (opening.isPresent()) {
        return opening;
      }
    }
    return Optional.empty();
  }

  private Result<Effect, CastProblem> ignite(
      Player caster, Block target, List<Block> blocks, BlockData data) {
    var denial =
        tools
            .guard()
            .denial(caster, ProtectedAction.BUILD, target.getLocation())
            .or(() -> tools.guard().blocks(caster, ProtectedAction.BUILD, blocks).firstDenial());
    if (denial.isPresent()) {
      return Result.err(new CastProblem.Protected(denial.get()));
    }
    var portal = data.getMaterial() == Material.NETHER_PORTAL;
    return Result.ok(
        new Effect() {
          @Override
          public void beforeCommit(Runnable commit, Runnable failed) {
            var event =
                new BlockIgniteEvent(
                    blocks.getFirst(), BlockIgniteEvent.IgniteCause.FLINT_AND_STEEL, caster);
            if (event.callEvent() && (!portal || mayCreatePortal(caster, blocks, data))) {
              commit.run();
            } else {
              failed.run();
            }
          }

          @Override
          public void apply() {
            blocks.forEach(block -> tools.changes().set(caster.getName(), block, data, !portal));
            tools.fx().cast(kind(), target.getLocation().add(0.5, 0.5, 0.5));
          }
        });
  }

  private static boolean mayCreatePortal(Player caster, List<Block> blocks, BlockData data) {
    var states =
        blocks.stream()
            .map(block -> {
              var state = block.getState();
              state.setBlockData(data);
              return state;
            })
            .toList();
    return new PortalCreateEvent(
            states, caster.getWorld(), caster, PortalCreateEvent.CreateReason.FIRE)
        .callEvent();
  }

  private static boolean fixture(Block block) {
    var type = block.getType();
    return Tag.CAMPFIRES.isTagged(type)
        || Tag.CANDLES.isTagged(type)
        || Tag.CANDLE_CAKES.isTagged(type);
  }

  private static PortalOpening.Cell cell(World world, BlockPos pos) {
    if (pos.y() < world.getMinHeight()
        || pos.y() >= world.getMaxHeight()
        || !world.isChunkLoaded(pos.x() >> 4, pos.z() >> 4)) {
      return PortalOpening.Cell.OTHER;
    }
    var type = world.getBlockAt(pos.x(), pos.y(), pos.z()).getType();
    if (type == Material.OBSIDIAN) {
      return PortalOpening.Cell.FRAME;
    }
    return type.isAir() ? PortalOpening.Cell.EMPTY : PortalOpening.Cell.OTHER;
  }
}
