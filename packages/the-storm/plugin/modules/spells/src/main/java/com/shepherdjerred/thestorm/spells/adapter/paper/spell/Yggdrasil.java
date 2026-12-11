package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Auras;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Trees;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.type.Leaves;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Yggdrasil (V): a great tree bursts from the ground where the caster looks and stands for a while.
 * Each second its shade heals the caster's allies beneath it and roots the hostile monsters and
 * players there that the caster may affect. The trunk and leaves are temporary blocks: only where
 * the caster may build, never on a creature, the leaves never decay, and all of it reverts on time
 * and after a crash.
 */
final class Yggdrasil implements Spell {

  private static final Duration PULSE = Duration.ofSeconds(1);

  /** How far a tree aimed at a wall's side may drop to find the ground below it. */
  private static final int MAX_DROP = 8;

  /** How long each pulse's healing lasts: past the next pulse, so it never flickers. */
  private static final int SHADE_SECONDS = 2;

  /** Rooted: slowness this strong all but stops a creature. */
  private static final int ROOT_AMPLIFIER = 6;

  private final SpellSettings.Yggdrasil settings;
  private final Toolbox tools;
  private final Material log;
  private final Material leaves;

  Yggdrasil(SpellSettings.Yggdrasil settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.log =
        PaperNames.solid(settings.log())
            .orElseThrow(() -> new IllegalStateException("yggdrasil log " + settings.log()));
    this.leaves =
        PaperNames.leaves(settings.leaves())
            .orElseThrow(() -> new IllegalStateException("yggdrasil leaves " + settings.leaves()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.YGGDRASIL;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var hit = tools.targets().blockInSight(caster, settings.range());
    var block = hit.map(found -> found.getHitBlock());
    var face = hit.map(found -> found.getHitBlockFace());
    if (block.isEmpty() || face.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBlockInSight()));
    }
    var base = ground(block.get().getRelative(face.get()));
    var tree = Trees.grow(Aim.pos(base), settings.trunkHeight(), settings.canopyRadius());
    var world = caster.getWorld();
    var trunk = Aim.blocks(world, tree.trunk());
    return Aim.buildable(tools, caster, trunk, Replaceability.Mode.OPEN_SPACE)
        .flatMap(allowed ->
            allowed.size() == trunk.size()
                ? Result.ok(allowed)
                : Result.err(CastProblem.noTarget(SpellsCopy.targetOpenSpace())))
        .map(logs -> {
          var canopy =
              tools
                  .guard()
                  .blocks(
                      caster,
                      ProtectedAction.BUILD,
                      tools
                          .blocks()
                          .eligible(
                              Aim.blocks(world, tree.canopy()), Replaceability.Mode.OPEN_SPACE))
                  .allowed();
          return grow(caster, logs, canopy, base.getLocation().add(0.5, 0, 0.5));
        });
  }

  /** The block a tree grows from: {@code start}, or the first block above the ground under it. */
  private static Block ground(Block start) {
    var at = start;
    for (var drop = 0; drop < MAX_DROP && at.getRelative(BlockFace.DOWN).isPassable(); drop++) {
      at = at.getRelative(BlockFace.DOWN);
    }
    return at;
  }

  private Effect grow(Player caster, List<Block> logs, List<Block> canopy, Location root) {
    var lasts = Duration.ofSeconds(settings.durationSeconds());
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        tools
            .blocks()
            .place(
                logs,
                log.createBlockData(),
                lasts,
                new TemporaryBlocks.GuardedPlacement(
                    () -> Aim.mayPlace(tools, caster, logs),
                    saved -> {
                      if (!saved) {
                        failed.run();
                        return;
                      }
                      if (!canopy.isEmpty()) {
                        tools
                            .blocks()
                            .placeFoliage(
                                canopy,
                                leaves.createBlockData(data -> ((Leaves) data).setPersistent(true)),
                                lasts,
                                new TemporaryBlocks.GuardedPlacement(
                                    () -> Aim.mayPlace(tools, caster, canopy), placed -> {}));
                      }
                      commit.run();
                    }));
      }

      @Override
      public void apply() {
        tools
            .lasting()
            .auras()
            .fixed(
                caster,
                root,
                new Auras.Aura(kind(), settings.shadeRadius(), PULSE, lasts),
                (owner, at, index) -> shade(owner, at));
        tools.fx().cast(kind(), root);
        tools.fx().burst(kind(), root.clone().add(0, settings.trunkHeight(), 0), 80, 2);
      }
    };
  }

  private void shade(Player caster, Location root) {
    var radius = settings.shadeRadius();
    tools.fx().burst(kind(), root.clone().add(0, settings.trunkHeight() - 1, 0), 20, radius / 2);
    tools.fx().ring(kind(), root, radius);
    var allies = new HashSet<UUID>();
    var reach = radius + Magic.at(caster).distance(root);
    for (var ally : tools.allies().around(caster, reach)) {
      if (ally.getLocation().distance(root) <= radius) {
        allies.add(ally.getUniqueId());
        Magic.potion(ally, PotionEffectType.REGENERATION, SHADE_SECONDS, settings.amplifier());
      }
    }
    var rooted =
        Harm.Blow.none()
            .withPotion(
                PotionEffectType.SLOWNESS, Magic.ticks(settings.rootSeconds()), ROOT_AMPLIFIER);
    for (var creature : tools.lasting().auras().inside(caster, root, radius, Targets.Mode.EFFECT)) {
      if (!allies.contains(creature.getUniqueId())
          && (creature instanceof Enemy || creature instanceof Player)) {
        tools.harm().strike(caster, creature, rooted);
      }
    }
  }
}
