package com.shepherdjerred.thestorm.landmarks.adapter.paper.boss;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Ground;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;

/** Rings on the floor of the room, all struck at the same moment. */
final class RingsAct implements Act {
  private static final Particle.DustOptions DUST =
      new Particle.DustOptions(Color.fromRGB(0xFF5A4D), 1.4F);

  /** Feet this far above the floor are out of reach. */
  private static final double HEIGHT = 2;

  private final Boss.Rings rules;
  private final Ground ground;
  private final Scene scene;
  private final Spot middle;
  private final List<Spot> rings = new ArrayList<>();
  private Instant strikes = Instant.MIN;

  RingsAct(Boss.Rings rules, Ground ground, Scene scene) {
    this.rules = rules;
    this.ground = ground;
    this.scene = scene;
    middle = scene.spots().one(ground.centre());
  }

  @Override
  public void begin(Spot boss) {
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (ground.holds(middle, at)) rings.add(new Spot(at.x(), middle.y(), at.z()));
    }
    for (var k = 0; k < rules.more(); k++) {
      var angle = scene.random().nextDouble() * 2 * Math.PI;
      var far = Math.sqrt(scene.random().nextDouble()) * (ground.radius() - 1);
      rings.add(middle.plus(Math.cos(angle) * far, 0, Math.sin(angle) * far));
    }
    strikes = scene.now().plus(rules.warning());
    scene.hint(LandmarksCopy.bossRings(), NamedTextColor.YELLOW);
    scene.sound(middle, Sound.BLOCK_BEACON_POWER_SELECT, 0.8F);
  }

  @Override
  public void tick(Spot boss) {
    if (rings.isEmpty()) return;
    var now = scene.now();
    if (scene.beat(3)) {
      var radius = rules.blow().radius();
      var left = Math.max(0, Duration.between(now, strikes).toMillis());
      for (var ring : rings) {
        scene.circle(ring, radius, DUST);
        scene.circle(ring, radius * left / rules.warning().toMillis(), DUST);
      }
    }
    if (now.isBefore(strikes)) return;
    strike();
    rings.clear();
  }

  private void strike() {
    for (var ring : rings) {
      scene
          .world()
          .spawnParticle(
              Particle.BLOCK,
              scene.location(ring).add(0, 0.5, 0),
              30,
              0.6,
              0.6,
              0.6,
              0,
              Material.POLISHED_BLACKSTONE_BRICKS.createBlockData());
    }
    scene.sound(middle, Sound.ENTITY_GENERIC_EXPLODE, 0.8F);
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (at.y() > middle.y() + HEIGHT || at.y() < middle.y() - 1) continue;
      // Two rings over each other hurt once.
      if (rings.stream().anyMatch(ring -> ring.flat(at) <= rules.blow().radius())) {
        scene.strike(player, scene.damage(rules.blow().damage()));
      }
    }
  }

  @Override
  public boolean busy() {
    return !rings.isEmpty();
  }

  @Override
  public void stop() {
    rings.clear();
  }
}
