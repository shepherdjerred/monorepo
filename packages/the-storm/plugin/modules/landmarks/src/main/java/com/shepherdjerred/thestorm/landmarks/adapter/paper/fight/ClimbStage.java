package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import com.shepherdjerred.thestorm.landmarks.domain.step.Volley;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/** Lightning strikes ringed spots on every floor with people, until somebody reaches the goal. */
public final class ClimbStage implements Stage {
  private static final int POINTS = 20;
  private static final Particle.DustOptions RING =
      new Particle.DustOptions(Color.fromRGB(0xB98CFF), 1.3F);

  /** A ring on the floor, and when lightning strikes it. */
  private record Ring(Spot at, Instant shown, Instant strikes, double damage) {}

  private final Climb climb;
  private final Scene scene;
  private final Spot goal;
  private final List<Spot> rods;
  private final Floors lesson;
  private final Floors rest;
  private final List<Ring> rings = new ArrayList<>();
  private double best;
  private boolean done;

  /** Spots that share their timing. */
  private static final class Floors {
    private final List<Spot> spots;
    private final java.time.Duration warning;
    private final double damage;
    private Instant next;

    Floors(List<Spot> spots, java.time.Duration warning, double damage, Instant first) {
      this.spots = spots;
      this.warning = warning;
      this.damage = damage;
      next = first;
    }
  }

  public ClimbStage(Climb climb, Scene scene) {
    this.climb = climb;
    this.scene = scene;
    goal = scene.spots().one(climb.goal().spot());
    rods = scene.spots().all(Climb.ROD);
    var low = scene.spots().low(Climb.STRIKE, climb.lesson().parts());
    var high =
        scene.spots().all(Climb.STRIKE).stream().filter(spot -> !low.contains(spot)).toList();
    var damage = scene.damage(climb.strikes().blow().damage());
    var start = scene.now().plusSeconds(3);
    lesson = new Floors(low, climb.lesson().warning(), damage * climb.lesson().damage(), start);
    rest = new Floors(high, climb.strikes().warning(), damage, start);
    scene.title(Texts.STEPS.of(climb.id()), Texts.STEP_HINTS.of(climb.id()));
  }

  @Override
  public void tick() {
    var now = scene.now();
    volley(lesson, now);
    volley(rest, now);
    if (scene.beat(3)) rings.forEach(ring -> draw(ring, now));
    rings.removeIf(ring -> {
      if (now.isBefore(ring.strikes())) return false;
      strike(ring);
      return true;
    });
    if (scene.beat(5)) look();
  }

  private void volley(Floors floors, Instant now) {
    if (now.isBefore(floors.next)) return;
    floors.next = now.plus(climb.strikes().every());
    var people = scene.fighters().stream().map(Scene::at).toList();
    for (var spot : Volley.choose(floors.spots, people, climb.strikes().share(), scene.random())) {
      rings.add(new Ring(spot, now, now.plus(floors.warning), floors.damage));
      scene.sound(spot, Sound.BLOCK_COPPER_BULB_TURN_ON, 1.6F);
    }
  }

  /** The ring itself, and a second one that closes in on the middle as the strike comes near. */
  private void draw(Ring ring, Instant now) {
    var whole = java.time.Duration.between(ring.shown(), ring.strikes()).toMillis();
    var left = Math.max(0, java.time.Duration.between(now, ring.strikes()).toMillis());
    var radius = climb.strikes().blow().radius();
    circle(ring.at(), radius);
    circle(ring.at(), radius * left / whole);
  }

  private void circle(Spot at, double radius) {
    for (var k = 0; k < POINTS; k++) {
      var angle = 2 * Math.PI * k / POINTS;
      scene
          .world()
          .spawnParticle(
              Particle.DUST,
              at.x() + Math.cos(angle) * radius,
              at.y() + 0.15,
              at.z() + Math.sin(angle) * radius,
              1,
              0,
              0,
              0,
              0,
              RING);
    }
  }

  private void strike(Ring ring) {
    scene.bolt(ring.at());
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      if (!Volley.hits(ring.at(), climb.strikes().blow().radius(), at)) continue;
      if (Volley.sheltered(at, rods)) spare(player);
      else scene.shock(player, ring.damage());
    }
  }

  private void spare(Player player) {
    scene.hint(player, LandmarksCopy.climbRod(), NamedTextColor.AQUA);
    scene
        .world()
        .spawnParticle(
            Particle.ELECTRIC_SPARK,
            scene.location(Scene.at(player)).add(0, 3, 0),
            20,
            0.3,
            0.5,
            0.3,
            0.1);
  }

  private void look() {
    var start = scene.spots().all(Climb.STRIKE).stream().mapToDouble(Spot::y).min().orElseThrow();
    for (var player : scene.fighters()) {
      var at = Scene.at(player);
      best = Math.max(best, (at.y() - start) / (goal.y() - start));
      if (at.distance(goal) <= climb.goal().radius()) done = true;
      else if (scene.beat(20) && !Volley.sheltered(at, rods)) {
        scene.hint(player, Texts.STEP_HINTS.of(climb.id()), NamedTextColor.YELLOW);
      }
    }
    if (done) scene.title(Texts.STEPS.of(climb.id()), LandmarksCopy.climbTop());
  }

  @Override
  public boolean done() {
    return done;
  }

  @Override
  public void stop() {
    rings.clear();
  }

  @Override
  public Status status() {
    return new Status(Texts.STEPS.of(climb.id()), best, BossBar.Color.PURPLE);
  }
}
