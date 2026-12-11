package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.util.List;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

/** Targeting shared by spells: find, then screen through protection, then refuse or proceed. */
final class Aim {

  private Aim() {}

  /** The creature in sight, if the caster's spell may affect it. */
  static Result<LivingEntity, CastProblem> creature(Toolbox tools, Player caster, double range) {
    return creature(tools, caster, range, Targets.Mode.DAMAGE);
  }

  /** Non-damaging effects leave NPCs alone because they produce no attributed damage event. */
  static Result<LivingEntity, CastProblem> creatureEffect(
      Toolbox tools, Player caster, double range) {
    return creature(tools, caster, range, Targets.Mode.EFFECT);
  }

  private static Result<LivingEntity, CastProblem> creature(
      Toolbox tools, Player caster, double range, Targets.Mode mode) {
    var target = tools.targets().inSight(caster, range, mode);
    if (target.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetCreatureInSight()));
    }
    var creature = target.get();
    return tools
        .guard()
        .harmDenial(caster, creature)
        .<Result<LivingEntity, CastProblem>>map(
            reason -> Result.err(new CastProblem.Protected(reason)))
        .orElseGet(() -> Result.ok(creature));
  }

  /** Every creature around the caster the spell may affect; refuses when there are none. */
  static Result<List<LivingEntity>, CastProblem> creaturesAround(
      Toolbox tools, Player caster, double radius) {
    return creaturesAround(tools, caster, radius, Targets.Mode.DAMAGE);
  }

  static Result<List<LivingEntity>, CastProblem> creatureEffectsAround(
      Toolbox tools, Player caster, double radius) {
    return creaturesAround(tools, caster, radius, Targets.Mode.EFFECT);
  }

  private static Result<List<LivingEntity>, CastProblem> creaturesAround(
      Toolbox tools, Player caster, double radius, Targets.Mode mode) {
    var screened = tools.guard().creatures(caster, tools.targets().inView(caster, radius, mode));
    return screened.isEmpty()
        ? Result.err(CastProblem.nothingAllowed(screened, SpellsCopy.targetCreatureNearby()))
        : Result.ok(screened.allowed());
  }

  /**
   * The hostile monsters the caster can see around them, leaving out those on land where the caster
   * may not build; refuses (naming {@code what}) when there are none.
   */
  static Result<List<Mob>, CastProblem> hostiles(
      Toolbox tools, Player caster, double radius, String what) {
    var screened = tools.guard().creatures(caster, tools.targets().hostilesInView(caster, radius));
    return screened.isEmpty()
        ? Result.err(CastProblem.nothingAllowed(screened, what))
        : Result.ok(screened.allowed());
  }

  /**
   * The blocks among {@code candidates} a temporary block may replace in {@code mode} and the
   * caster may build on; refuses when there are none.
   */
  static Result<List<Block>, CastProblem> buildable(
      Toolbox tools, Player caster, List<Block> candidates, Replaceability.Mode mode) {
    var eligible = tools.blocks().eligible(candidates, mode);
    var screened = tools.guard().blocks(caster, ProtectedAction.BUILD, eligible);
    return screened.isEmpty()
        ? Result.err(CastProblem.nothingAllowed(screened, SpellsCopy.targetOpenSpace()))
        : Result.ok(screened.allowed());
  }

  /** A delayed construction may apply only while the caster may still build its footprint. */
  static boolean mayPlace(Toolbox tools, Player caster, List<Block> footprint) {
    return caster.isOnline()
        && !caster.isDead()
        && !tools.sealed().isSealed(caster.getWorld())
        && footprint.stream()
            .allMatch(block ->
                block.getWorld().equals(caster.getWorld())
                    && tools
                        .guard()
                        .denial(caster, ProtectedAction.BUILD, block.getLocation())
                        .isEmpty());
  }

  /** The world's blocks at {@code positions}. */
  static List<Block> blocks(World world, List<BlockPos> positions) {
    return positions.stream().map(pos -> world.getBlockAt(pos.x(), pos.y(), pos.z())).toList();
  }

  /** The block position containing {@code block}. */
  static BlockPos pos(Block block) {
    return new BlockPos(block.getX(), block.getY(), block.getZ());
  }

  // Spells batch 2

  /** The hostile monster in sight a spell may control; refuses naming a hostile monster. */
  static Result<Mob, CastProblem> controllableHostile(Toolbox tools, Player caster, double range) {
    var target =
        tools.targets().hostileInSight(caster, range).filter(mob -> tools.mobs().controllable(mob));
    if (target.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetHostileInSight()));
    }
    var mob = target.get();
    return tools
        .guard()
        .harmDenial(caster, mob)
        .<Result<Mob, CastProblem>>map(reason -> Result.err(new CastProblem.Protected(reason)))
        .orElseGet(() -> Result.ok(mob));
  }

  /**
   * The hostile monsters the caster can see around them that a spell may control, leaving out those
   * on land where the caster may not build; refuses when there are none.
   */
  static Result<List<Mob>, CastProblem> controllableHostiles(
      Toolbox tools, Player caster, double radius) {
    return hostiles(tools, caster, radius, SpellsCopy.targetMonsterNearby())
        .flatMap(mobs -> {
          var controllable = mobs.stream().filter(mob -> tools.mobs().controllable(mob)).toList();
          return controllable.isEmpty()
              ? Result.err(CastProblem.noTarget(SpellsCopy.targetMonsterNearby()))
              : Result.ok(controllable);
        });
  }

  /**
   * The blocks among {@code candidates} a passable temporary block (a cobweb, a light) may replace
   * in {@code mode} and the caster may build on, creatures or not; refuses when there are none.
   */
  static Result<List<Block>, CastProblem> passable(
      Toolbox tools, Player caster, List<Block> candidates, Replaceability.Mode mode) {
    var eligible = tools.blocks().eligiblePassable(candidates, mode);
    var screened = tools.guard().blocks(caster, ProtectedAction.BUILD, eligible);
    return screened.isEmpty()
        ? Result.err(CastProblem.nothingAllowed(screened, SpellsCopy.targetOpenSpace()))
        : Result.ok(screened.allowed());
  }
}
