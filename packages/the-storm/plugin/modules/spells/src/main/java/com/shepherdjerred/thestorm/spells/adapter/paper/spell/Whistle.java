package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.Collection;
import org.bukkit.Location;
import org.bukkit.entity.AbstractHorse;
import org.bukkit.entity.Cat;
import org.bukkit.entity.Parrot;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.entity.Wolf;

/** Calls nearby animals tamed by the caster to a safe spot by their side. */
final class Whistle implements Spell {

  private final SpellSettings.Range settings;
  private final Toolbox tools;

  Whistle(SpellSettings.Range settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.WHISTLE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var pets =
        at.getWorld()
            .getNearbyEntitiesByType(
                Tameable.class, at, settings.range(), pet -> mayCall(caster, pet, at));
    if (pets.isEmpty()) {
      return Result.err(CastProblem.noTarget(SpellsCopy.targetPetNearby()));
    }
    return Result.ok(
        new Effect() {
          @Override
          public void beforeCommit(Runnable commit, Runnable failed) {
            if (move(caster, at, pets)) {
              commit.run();
            } else {
              failed.run();
            }
          }

          @Override
          public void apply() {
            tools.fx().cast(kind(), at);
          }
        });
  }

  private boolean move(Player caster, Location at, Collection<Tameable> pets) {
    var moved = false;
    for (var pet : pets) {
      if (mayCall(caster, pet, at)
          && tools.teleports().sizedArrival(caster, pet, at, 3)
              instanceof Result.Ok<Location, CastProblem>(var spot)) {
        moved |= pet.teleport(spot);
      }
    }
    return moved;
  }

  private boolean mayCall(Player caster, Tameable pet, Location at) {
    var origin = pet.getLocation();
    var range = settings.range();
    return pet.isValid()
        && !pet.isDead()
        && ownedBy(caster, pet)
        && origin.getWorld().equals(at.getWorld())
        && origin.distanceSquared(at) <= range * range
        && tools.guard().denial(caster, ProtectedAction.BUILD, origin).isEmpty();
  }

  private static boolean ownedBy(Player caster, Tameable pet) {
    var owner = pet.getOwner();
    return pet.isTamed()
        && (pet instanceof Wolf
            || pet instanceof Cat
            || pet instanceof Parrot
            || pet instanceof AbstractHorse)
        && owner != null
        && owner.getUniqueId().equals(caster.getUniqueId())
        && !pet.isInsideVehicle()
        && pet.getPassengers().isEmpty();
  }
}
