package com.shepherdjerred.thestorm.landmarks.adapter.paper.boss;

import com.shepherdjerred.thestorm.core.boss.Push;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Places;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import java.time.Instant;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;

/** The boss draws breath, and then everybody near it is thrown back. */
final class ShoveAct implements Act {
  private static final Particle.DustOptions DUST =
      new Particle.DustOptions(Color.fromRGB(0x9AD8FF), 1.6F);

  private final Boss.Shove rules;
  private final Scene scene;
  private @Nullable Instant lands;

  ShoveAct(Boss.Shove rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
  }

  @Override
  public void begin(Spot boss) {
    lands = scene.now().plus(rules.warning());
    scene.hint(LandmarksCopy.bossShove(), NamedTextColor.AQUA);
    scene.sound(boss, Sound.ENTITY_BREEZE_INHALE, 0.6F);
  }

  @Override
  public void tick(Spot boss) {
    if (lands == null) return;
    if (scene.beat(4)) scene.circle(boss, rules.radius(), DUST);
    if (scene.now().isBefore(lands)) return;
    lands = null;
    scene.world().spawnParticle(Particle.GUST_EMITTER_LARGE, scene.location(boss).add(0, 1, 0), 1);
    scene.sound(boss, Sound.ENTITY_BREEZE_WIND_BURST, 0.6F);
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (at.distance(boss) > rules.radius()) continue;
      var push = Push.away(Places.boss(boss), Places.boss(at), rules.push());
      player.setVelocity(new Vector(push.x(), push.y(), push.z()));
    }
  }

  @Override
  public boolean busy() {
    return lands != null;
  }
}
