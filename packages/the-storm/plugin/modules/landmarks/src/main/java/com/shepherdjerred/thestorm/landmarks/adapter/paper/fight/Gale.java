package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.core.boss.Push;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Places;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Ground;
import com.shepherdjerred.thestorm.landmarks.domain.step.Shelter;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/** Wind from the boss outward. Behind a conductor the air is still; the rim of the floor is not. */
final class Gale {
  /** Ticks between two gusts. */
  private static final int GUST = 4;

  /** Ticks between two shocks at the edge. */
  private static final int SHOCK = 10;

  private final StormBoss.Gale rules;
  private final Ground ground;
  private final Scene scene;
  private final Spot middle;
  private final List<Spot> posts;

  /** What this gale has taken from each player. */
  private final Map<UUID, Double> taken = new HashMap<>();

  private Instant blows = Instant.MIN;
  private Instant ends = Instant.MIN;

  Gale(StormBoss.Gale rules, Ground ground, Scene scene) {
    this.rules = rules;
    this.ground = ground;
    this.scene = scene;
    middle = scene.spots().one(ground.centre());
    posts = scene.spots().all(StormBoss.COVER);
  }

  void begin() {
    blows = scene.now().plus(rules.warning());
    ends = blows.plus(rules.blows());
    taken.clear();
    scene.hint(LandmarksCopy.stormGaleHint(), NamedTextColor.AQUA);
    scene.sound(middle, Sound.ENTITY_BREEZE_INHALE, 0.5F);
  }

  boolean busy() {
    return scene.now().isBefore(ends);
  }

  /**
   * Blows, if it is time.
   *
   * @param wind where the boss is
   */
  void tick(Spot wind) {
    var now = scene.now();
    if (!now.isBefore(ends)) return;
    if (scene.beat(5)) edge();
    if (now.isBefore(blows)) return;
    if (scene.beat(SHOCK)) scene.sound(middle, Sound.ENTITY_BREEZE_WIND_BURST, 0.6F);
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (!ground.holds(middle, at)) continue;
      if (scene.beat(GUST) && !Shelter.behind(wind, at, posts)) push(player, wind, at);
      if (scene.beat(SHOCK) && middle.flat(at) >= rules.wind().edge()) {
        shock(player);
      }
    }
  }

  private void shock(Player player) {
    var health = player.getAttribute(Attribute.MAX_HEALTH);
    if (health == null) return;
    var before = taken.getOrDefault(player.getUniqueId(), 0.0);
    var damage = rules.wind().shock(scene.damage(rules.wind().damage()), before, health.getValue());
    if (damage <= 0) return;
    taken.put(player.getUniqueId(), before + damage);
    scene.shock(player, damage);
  }

  private void push(Player player, Spot wind, Spot at) {
    var push = Push.away(Places.boss(wind), Places.boss(at), rules.wind().push());
    var fall = Math.min(0, player.getVelocity().getY());
    player.setVelocity(new Vector(push.x(), fall, push.z()));
    scene
        .world()
        .spawnParticle(
            Particle.CLOUD, at.x(), at.y() + 1, at.z(), 0, push.x(), 0.05, push.z(), 1.5);
  }

  /** The rim sparks from the warning on. */
  private void edge() {
    for (var k = 0; k < 48; k++) {
      var angle = 2 * Math.PI * k / 48;
      var far = rules.wind().edge() + scene.random().nextDouble() * 2;
      scene
          .world()
          .spawnParticle(
              Particle.ELECTRIC_SPARK,
              middle.x() + Math.cos(angle) * far,
              middle.y() + 0.2,
              middle.z() + Math.sin(angle) * far,
              1,
              0.1,
              0.1,
              0.1,
              0);
    }
  }
}
