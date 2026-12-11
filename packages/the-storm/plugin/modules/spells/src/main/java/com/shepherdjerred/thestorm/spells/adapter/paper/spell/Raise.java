package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.Duration;
import java.util.List;
import java.util.function.BooleanSupplier;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;

/**
 * The effect of a spell that raises temporary blocks (Dome, Stairway, Pillar): the blocks are
 * recorded and placed before the cast pays, a failed placement refunds it, and the spell's
 * particles rise from each block once it stands.
 */
final class Raise {

  /**
   * What to raise.
   *
   * @param material the block to place
   * @param duration how long it stands
   * @param stillValid checked again after the record is stored, before the world changes
   * @param heard where the spell's sound plays
   */
  record Plan(BlockData material, Duration duration, BooleanSupplier stillValid, Location heard) {}

  private Raise() {}

  /** Raises {@code blocks} for {@code kind} as {@code plan} says. */
  static Effect blocks(Toolbox tools, SpellKind kind, List<Block> blocks, Plan plan) {
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        tools
            .blocks()
            .place(
                blocks,
                plan.material(),
                plan.duration(),
                new TemporaryBlocks.GuardedPlacement(
                    plan.stillValid(),
                    saved -> {
                      if (saved) {
                        commit.run();
                      } else {
                        failed.run();
                      }
                    }));
      }

      @Override
      public void apply() {
        blocks.forEach(
            block -> tools.fx().burst(kind, block.getLocation().add(0.5, 0.5, 0.5), 3, 0.3));
        tools.fx().sound(kind, plan.heard());
      }
    };
  }
}
