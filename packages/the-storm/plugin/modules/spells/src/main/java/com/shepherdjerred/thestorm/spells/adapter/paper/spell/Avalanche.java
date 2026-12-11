package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.Harm;
import com.shepherdjerred.thestorm.spells.adapter.paper.PaperNames;
import com.shepherdjerred.thestorm.spells.adapter.paper.Strikes;
import com.shepherdjerred.thestorm.spells.adapter.paper.Targets;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocks;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.geometry.Cone;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.lasting.Volleys;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffectType;

/**
 * Avalanche (V): a wall of snow rolls out in front of the caster. Every creature it reaches that
 * the caster may harm is buried once: hurt, heavily slowed, frozen, and held in a temporary
 * powder-snow trap at its feet where the caster may build. The snow is particles and the traps
 * revert on time; nothing else in the world changes.
 */
final class Avalanche implements Spell {

  private static final Duration TELEGRAPH = Duration.ofMillis(200);
  private static final Duration BETWEEN_WAVES = Duration.ofMillis(150);

  /** How far the wall rolls each wave, in blocks. */
  private static final double STEP = 2;

  /** How wide the cone opens either side of the way the caster faces. */
  private static final double HALF_ANGLE = 35;

  /** The telegraph ring at the caster's feet. */
  private static final double TELEGRAPH_RADIUS = 1.5;

  private final SpellSettings.Avalanche settings;
  private final Toolbox tools;
  private final Material snow;

  Avalanche(SpellSettings.Avalanche settings, Toolbox tools) {
    this.settings = settings;
    this.tools = tools;
    this.snow =
        PaperNames.passable(settings.material())
            .orElseThrow(
                () -> new IllegalStateException("avalanche material " + settings.material()));
  }

  @Override
  public SpellKind kind() {
    return SpellKind.AVALANCHE;
  }

  @Override
  public Result<Effect, CastProblem> prepare(Player caster) {
    var feet = Magic.at(caster);
    var cone =
        new Cone(Magic.vec(feet), Vec3.facing(feet.getYaw(), 0), settings.range(), HALF_ANGLE);
    var waves = (int) Math.ceil(settings.range() / STEP);
    return Result.ok(() -> {
      var buried = new HashSet<UUID>();
      tools
          .lasting()
          .strikes()
          .launch(
              caster,
              new Strikes.Target(kind(), feet, TELEGRAPH_RADIUS),
              new Volleys.Plan(TELEGRAPH, waves, BETWEEN_WAVES),
              (owner, at, wave) -> roll(owner, at, new Slide(cone, buried), wave));
      tools.fx().sound(kind(), feet);
    });
  }

  /** The snow's path and whom it has already buried. */
  private record Slide(Cone cone, Set<UUID> buried) {}

  private void roll(Player caster, Location origin, Slide slide, int wave) {
    var cone = slide.cone();
    var buried = slide.buried();
    var from = wave * STEP;
    var to = from + STEP;
    snowWall(origin, cone, to);
    for (var victim :
        tools.lasting().auras().inside(caster, origin, settings.range(), Targets.Mode.DAMAGE)) {
      if (cone.slice(Magic.vec(victim.getLocation()), from, to)
          && buried.add(victim.getUniqueId())) {
        bury(caster, victim);
      }
    }
  }

  private void bury(Player caster, LivingEntity victim) {
    var blow =
        Harm.Blow.none()
            .withDamage(settings.damage())
            .withPotion(
                PotionEffectType.SLOWNESS,
                Magic.ticks(settings.slownessSeconds()),
                settings.amplifier())
            .withFreeze(Magic.ticks(settings.freezeSeconds()));
    if (!tools.harm().strike(caster, victim, blow)) {
      return;
    }
    tools.fx().burst(kind(), Magic.chest(victim), 20, 0.5);
    var trap =
        tools
            .guard()
            .blocks(
                caster,
                ProtectedAction.BUILD,
                tools
                    .blocks()
                    .eligiblePassable(
                        List.of(victim.getLocation().getBlock()), Replaceability.Mode.OPEN_SPACE));
    if (!trap.allowed().isEmpty()) {
      tools
          .blocks()
          .placePassable(
              trap.allowed(),
              snow.createBlockData(),
              Duration.ofSeconds(settings.trapSeconds()),
              new TemporaryBlocks.GuardedPlacement(
                  () -> Aim.mayPlace(tools, caster, trap.allowed()), placed -> {}));
    }
  }

  /** The rolling wall of snow at {@code distance} along the cone, edge to edge. */
  private void snowWall(Location origin, Cone cone, double distance) {
    var middle = cone.at(distance);
    var across = new Vec3(-cone.axis().z(), 0, cone.axis().x());
    var half = cone.widthAt(distance) / 2;
    for (var offset = -half; offset <= half; offset += STEP) {
      var point = middle.plus(across.times(offset));
      tools
          .fx()
          .burst(
              kind(), new Location(origin.getWorld(), point.x(), point.y() + 1, point.z()), 6, 0.6);
    }
    tools.fx().sound(kind(), new Location(origin.getWorld(), middle.x(), middle.y(), middle.z()));
  }
}
