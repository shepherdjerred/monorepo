package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Summons;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import io.papermc.paper.datacomponent.item.ResolvableProfile;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Vector;

/**
 * Mirror Image (III): copies of the caster (mannequins wearing their skin, never their items)
 * scatter around them while they turn invisible for a moment. Hostile monsters near a copy that
 * were after the caster turn on the copy instead, and any hit pops it. The copies are summons
 * ({@link Summons}): they drop nothing, are never saved and vanish when their time is up.
 */
final class MirrorImage implements Spell {

  private final SpellSettings.Decoys settings;
  private final Toolbox tools;

  MirrorImage(SpellSettings.Decoys settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
  }

  @Override
  public SpellKind kind() {
    return SpellKind.MIRRORIMAGE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var at = Magic.at(caster);
    var spec =
        new Summons.Spec<>(
            kind(),
            Mannequin.class,
            Duration.ofSeconds(settings.durationSeconds()),
            settings.copies(),
            Summons.Hurt.VANISHES,
            settings.lureRadius(),
            copy -> copy.setProfile(ResolvableProfile.resolvableProfile(caster.getPlayerProfile())),
            this::lure);
    return Result.ok(
        new Effect() {
          private final List<Mannequin> copies = new ArrayList<>();

          @Override
          public void beforeCommit(Runnable commit, Runnable failed) {
            for (var index = 0; index < settings.copies(); index++) {
              tools.summons().summon(caster, at, spec).ifPresent(copies::add);
            }
            (copies.isEmpty() ? failed : commit).run();
          }

          @Override
          public void apply() {
            var turn = 2 * Math.PI / copies.size();
            var start = Math.toRadians(at.getYaw()) + tools.random().nextDouble(turn);
            for (var index = 0; index < copies.size(); index++) {
              var angle = start + turn * index;
              copies
                  .get(index)
                  .setVelocity(
                      new Vector(Math.cos(angle), 0.25, Math.sin(angle))
                          .multiply(settings.scatter()));
            }
            Magic.potion(caster, PotionEffectType.INVISIBILITY, settings.invisibleSeconds(), 0);
            tools.fx().cast(kind(), Magic.chest(caster));
          }
        });
  }

  /** Turns hostile monsters near {@code copy} that are after its caster onto the copy. */
  private void lure(Player caster, Entity copy) {
    if (!(copy instanceof LivingEntity decoy)) {
      return;
    }
    for (var mob :
        copy.getWorld()
            .getNearbyEntitiesByType(
                Mob.class,
                copy.getLocation(),
                settings.lureRadius(),
                mob -> mob instanceof Enemy && caster.equals(mob.getTarget()))) {
      if (!tools.targets().isImmune(mob) && tools.guard().harmDenial(caster, mob).isEmpty()) {
        mob.setTarget(decoy);
      }
    }
  }
}
