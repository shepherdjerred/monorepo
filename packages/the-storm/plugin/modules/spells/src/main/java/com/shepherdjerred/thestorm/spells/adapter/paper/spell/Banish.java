package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Pull;
import org.bukkit.Location;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Banish (III): flings the hostile monster in sight far away, onto a safe spot in loaded land the
 * caster may both enter and build on, so nobody's claim becomes a dumping ground. Bosses, immune
 * mobs, scripted NPCs, Citizens bodies, named or tamed mobs and monsters on land where the caster
 * may not build (someone's farm) are never banished.
 */
final class Banish implements Spell {

  /** How many random landings to try before giving up. */
  private static final int TRIES = 16;

  /** How far from each random landing to look for a safe spot. */
  private static final int SEARCH_RADIUS = 4;

  private final SpellSettings.Banish settings;
  private final Toolbox tools;

  Banish(SpellSettings.Banish settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.BANISH;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var target =
        tools
            .targets()
            .hostileInSight(caster, settings.range())
            .filter(mob -> tools.mobs().controllable(mob))
            .filter(Banish::wild);
    if (target.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetBanishableInSight()));
    }
    var mob = target.get();
    var denial = tools.harm().denial(caster, mob);
    if (denial.isPresent()) {
      return Result.err(new CastProblem.Protected(denial.get()));
    }
    return landing(caster, mob).map(spot -> banish(caster, mob, spot));
  }

  /** Neither named nor tamed: nobody's own creature. */
  private static boolean wild(Mob mob) {
    return mob.customName() == null && !(mob instanceof Tameable pet && pet.isTamed());
  }

  /** The first random landing that is safe, loaded and open to the caster, or why none is. */
  private Result<Location, CastProblem> landing(Player caster, Mob mob) {
    var at = mob.getLocation();
    var world = at.getWorld();
    Result<Location, CastProblem> last = Result.err(CastProblem.refused(new Refusal.NoSafeSpot()));
    for (var point :
        Pull.scatter(
            Magic.vec(at),
            new Pull.Ring(settings.minDistance(), settings.maxDistance()),
            TRIES,
            tools.random())) {
      var x = (int) Math.floor(point.x());
      var z = (int) Math.floor(point.z());
      if (!world.isChunkLoaded(x >> 4, z >> 4)) {
        continue;
      }
      var wanted = new Location(world, x + 0.5, world.getHighestBlockYAt(x, z) + 1.0, z + 0.5);
      var spot = tools.teleports().arrival(caster, wanted, SEARCH_RADIUS);
      if (spot instanceof Result.Ok<Location, CastProblem>(var found)) {
        var build = tools.guard().denial(caster, ProtectedAction.BUILD, found);
        if (build.isEmpty()) {
          return spot;
        }
        last = Result.err(new CastProblem.Protected(build.get()));
      } else {
        last = spot;
      }
    }
    return last;
  }

  private Effect banish(Player caster, Mob mob, Location spot) {
    var from = mob.getLocation();
    return new Effect() {
      @Override
      public void beforeCommit(Runnable commit, Runnable failed) {
        if (tools.harm().denial(caster, mob).isPresent()
            || !mob.teleport(spot, PlayerTeleportEvent.TeleportCause.PLUGIN)) {
          failed.run();
          return;
        }
        mob.setTarget(null);
        mob.setFallDistance(0);
        tools.harm().breakStealth(caster);
        commit.run();
      }

      @Override
      public void apply() {
        tools.fx().line(kind(), caster.getEyeLocation(), from.clone().add(0, 1, 0));
        tools.fx().cast(kind(), from);
      }
    };
  }
}
