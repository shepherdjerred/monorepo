package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Ground;
import com.shepherdjerred.thestorm.landmarks.domain.step.Pattern;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;

/** Lightning on parts of the summit's floor: they glow first, then all of them are struck. */
final class StruckFloor {
  private static final Particle.DustOptions GLOW =
      new Particle.DustOptions(Color.fromRGB(0xFFD34D), 1.6F);

  /** Feet this far above the floor are out of reach. */
  private static final double HEIGHT = 1.1;

  private record Cast(Pattern pattern, int turn, Instant strikes) {}

  private final StormBoss.Patterns rules;
  private final Ground ground;
  private final Scene scene;
  private final Spot middle;
  private final List<Cast> casts = new ArrayList<>();

  StruckFloor(StormBoss.Patterns rules, Ground ground, Scene scene) {
    this.rules = rules;
    this.ground = ground;
    this.scene = scene;
    middle = scene.spots().one(ground.centre());
  }

  /**
   * Marks a pattern.
   *
   * @param twice whether the rest of the floor is struck right after it
   */
  void cast(boolean twice) {
    var patterns = Pattern.values();
    var pattern = patterns[scene.random().nextInt(patterns.length)];
    var turn = scene.random().nextInt(8);
    var strikes = scene.now().plus(rules.warning());
    casts.add(new Cast(pattern, turn, strikes));
    if (twice) {
      var other = pattern == Pattern.STRIPES ? turn + 4 : turn + 1;
      casts.add(new Cast(pattern, other, strikes.plus(rules.warning())));
    }
    scene.sound(middle, Sound.BLOCK_BEACON_POWER_SELECT, 1.5F);
  }

  boolean busy() {
    return !casts.isEmpty();
  }

  void tick() {
    if (casts.isEmpty()) return;
    var now = scene.now();
    var first = casts.getFirst();
    if (scene.beat(4)) glow(first);
    if (now.isBefore(first.strikes())) return;
    casts.removeFirst();
    strike(first);
  }

  private boolean struck(Cast cast, double dx, double dz) {
    return cast.pattern().strikes(dx, dz, cast.turn());
  }

  private void glow(Cast cast) {
    var reach = (int) ground.radius();
    for (var dx = -reach; dx <= reach; dx++) {
      for (var dz = -reach; dz <= reach; dz++) {
        if (Math.hypot(dx, dz) > ground.radius() || !struck(cast, dx, dz)) continue;
        scene
            .world()
            .spawnParticle(
                Particle.DUST,
                middle.x() + dx,
                middle.y() + 0.12,
                middle.z() + dz,
                1,
                0.2,
                0,
                0.2,
                0,
                GLOW);
      }
    }
  }

  private void strike(Cast cast) {
    for (var k = 0; k < 9; k++) {
      var angle = scene.random().nextDouble() * 2 * Math.PI;
      var far = Math.sqrt(scene.random().nextDouble()) * (ground.radius() - 1);
      var dx = Math.cos(angle) * far;
      var dz = Math.sin(angle) * far;
      if (struck(cast, dx, dz)) scene.bolt(middle.plus(dx, 0, dz));
    }
    scene.sound(middle, Sound.ENTITY_LIGHTNING_BOLT_IMPACT, 0.8F);
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (!ground.holds(middle, at) || at.y() > middle.y() + HEIGHT) continue;
      if (struck(cast, at.x() - middle.x(), at.z() - middle.z())) {
        scene.shock(player, scene.damage(rules.damage()));
      }
    }
  }

  void stop() {
    casts.clear();
  }
}
