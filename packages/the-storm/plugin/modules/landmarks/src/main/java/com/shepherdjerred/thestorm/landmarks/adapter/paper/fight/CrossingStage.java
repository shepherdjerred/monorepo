package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Crossing;
import com.shepherdjerred.thestorm.landmarks.domain.step.Way;
import java.time.Instant;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/** Gusts blow across a narrow way until somebody has walked all of it. Sneaking holds on. */
public final class CrossingStage implements Stage {
  /** Ticks between two pushes of one gust. */
  private static final int PUSH = 4;

  private final Crossing rules;
  private final Scene scene;
  private final Spot goal;
  private final Way way;
  private Spot wind;
  private Instant next;
  private Instant blows = Instant.MIN;
  private Instant ends = Instant.MIN;
  private int best;
  private boolean done;

  public CrossingStage(Crossing rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
    goal = scene.spots().one(rules.goal().spot());
    way = new Way(scene.spots().one(Crossing.START), goal, rules.stretches());
    wind = way.across(true);
    next = scene.now().plus(rules.gusts().every());
    scene.title(Texts.STEPS.of(rules.id()), Texts.STEP_HINTS.of(rules.id()));
  }

  @Override
  public void tick() {
    var now = scene.now();
    if (!now.isBefore(next)) announce(now);
    if (now.isBefore(ends)) blow(now);
    if (scene.beat(5)) scene.fighters().forEach(this::look);
  }

  private void announce(Instant now) {
    var gusts = rules.gusts();
    var left = scene.random().nextBoolean();
    wind = way.across(left);
    blows = now.plus(gusts.warning());
    ends = blows.plus(gusts.blows());
    next = now.plus(gusts.every());
    for (var player : scene.fighters()) {
      scene.hint(player, LandmarksCopy.crossingGust(), NamedTextColor.AQUA);
      scene.sound(Scene.at(player), Sound.ENTITY_BREEZE_INHALE, 0.5F);
    }
  }

  private void blow(Instant now) {
    if (!scene.beat(PUSH)) return;
    var blowing = !now.isBefore(blows);
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (at.distance(goal) <= rules.goal().radius()) continue;
      stream(at, blowing ? 1.2 : 0.3);
      if (!blowing) continue;
      if (scene.beat(2 * PUSH)) scene.sound(at, Sound.ENTITY_BREEZE_WIND_BURST, 0.7F);
      if (player.isSneaking() && grounded(at)) {
        scene.hint(player, LandmarksCopy.crossingHeld(), NamedTextColor.GREEN);
      } else {
        push(player);
      }
    }
  }

  /** Streaks of cloud around a player, in the direction of the wind. */
  private void stream(Spot at, double speed) {
    for (var k = 0; k < 6; k++) {
      var from =
          at.plus(
              scene.random().nextDouble(-4, 4) - 3 * wind.x(),
              scene.random().nextDouble(0, 3),
              scene.random().nextDouble(-4, 4) - 3 * wind.z());
      scene
          .world()
          .spawnParticle(Particle.CLOUD, scene.location(from), 0, wind.x(), 0, wind.z(), speed);
    }
  }

  private void push(Player player) {
    var push = rules.gusts().push();
    var now = player.getVelocity();
    player.setVelocity(new Vector(wind.x() * push, Math.min(0, now.getY()), wind.z() * push));
  }

  /** Whether something solid is right under these feet. */
  private boolean grounded(Spot at) {
    return scene.location(at.plus(0, -0.6, 0)).getBlock().isSolid();
  }

  private void look(Player player) {
    var at = Scene.at(player);
    var id = player.getUniqueId();
    if (grounded(at)) way.step(id, at);
    best = Math.max(best, way.walked(id));
    if (at.distance(goal) <= rules.goal().radius()) arrive(player);
    else if (scene.beat(60) && !scene.now().isBefore(ends)) {
      scene.hint(player, Texts.STEP_HINTS.of(rules.id()), NamedTextColor.YELLOW);
    }
  }

  private void arrive(Player player) {
    if (way.whole(player.getUniqueId())) done = true;
    else if (scene.beat(20)) {
      var walked = way.walked(player.getUniqueId());
      scene.hint(
          player, LandmarksCopy.crossingMissed(walked, rules.stretches()), NamedTextColor.RED);
    }
  }

  @Override
  public boolean done() {
    return done;
  }

  /** Nobody joins once the first of them is halfway. */
  @Override
  public boolean closed() {
    return 2 * best >= rules.stretches();
  }

  @Override
  public void stop() {
    // It leaves nothing behind.
  }

  @Override
  public Status status() {
    return new Status(
        LandmarksCopy.crossingBar(best, rules.stretches()),
        (double) best / rules.stretches(),
        BossBar.Color.WHITE);
  }
}
