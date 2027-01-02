package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.core.boss.AbilityClock;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Champion;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormShield;
import java.util.List;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.EntityType;

/**
 * The Tempest. A shield takes most of the damage until one of its own sparks blows up beside it.
 */
public final class StormStage implements Stage {
  /** An explosion this near breaks the shield. */
  private static final double NEAR = 5.5;

  private enum Attack {
    LIGHTNING,
    GALE,
    SPARKS
  }

  private final StormBoss rules;
  private final Scene scene;
  private final Spot middle;
  private final StormShield shield;
  private final StruckFloor floor;
  private final Gale gale;
  private final Sparks sparks;
  private final Champion tempest;
  private AbilityClock<Attack> clock;

  public StormStage(StormBoss rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
    middle = scene.spots().one(rules.ground().centre());
    var storm = rules.storm();
    shield = new StormShield(storm.shield());
    floor = new StruckFloor(storm.patterns(), rules.ground(), scene);
    gale = new Gale(storm.gale(), rules.ground(), scene);
    sparks = new Sparks(storm.sparks(), scene, this::burst);
    var look =
        new Champion.Look(LandmarksCopy.stormName(), EntityType.BREEZE, Material.AIR, rules.body());
    tempest = new Champion(rules.ground(), scene, look, new Fight());
    clock = clock();
  }

  /** What the Tempest does besides its attacks. */
  private final class Fight implements Champion.Fight {
    @Override
    public double passes() {
      if (shield.up(scene.now())) {
        tempest.place().ifPresent(at -> scene.sound(at, Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 1.6F));
      }
      return shield.passes(scene.now());
    }

    @Override
    public void gathers() {
      scene.title(LandmarksCopy.stormName(), LandmarksCopy.stormGathers());
    }

    @Override
    public void appears() {
      clock = clock();
      scene.world().strikeLightningEffect(scene.location(middle));
      scene.title(LandmarksCopy.stormName(), LandmarksCopy.stormShieldHint());
    }
  }

  private AbilityClock<Attack> clock() {
    var storm = rules.storm();
    return AbilityClock.start(
        List.of(Attack.values()),
        attack ->
            switch (attack) {
              case LIGHTNING -> storm.patterns().every();
              case GALE -> storm.gale().every();
              case SPARKS -> storm.sparks().every();
            },
        scene.now());
  }

  @Override
  public void tick() {
    var at = tempest.tick();
    if (at.isEmpty()) {
      if (!tempest.here()) await();
      return;
    }
    fire();
    floor.tick();
    gale.tick(at.get());
    sparks.tick();
    if (scene.beat(4)) aura(at.get());
  }

  private void await() {
    if (!tempest.gathering()) {
      if (scene.beat(40)) scene.hint(LandmarksCopy.stormWaiting(), NamedTextColor.YELLOW);
    } else if (scene.beat(8)) {
      scene.bolt(
          middle.plus(scene.random().nextDouble() * 8 - 4, 0, scene.random().nextDouble() * 8 - 4));
    }
  }

  private void fire() {
    var fired = clock.fire(scene.now());
    clock = fired.clock();
    for (var attack : fired.due()) {
      switch (attack) {
        // One thing to watch at a time: no lightning while the wind decides where players stand.
        case LIGHTNING -> {
          if (gale.busy() || floor.busy()) break;
          floor.cast(tempest.left() < rules.storm().patterns().low());
          scene.hint(LandmarksCopy.stormFloorHint(), NamedTextColor.YELLOW);
        }
        case GALE -> gale.begin();
        case SPARKS -> sparks.call();
      }
    }
  }

  /** A spark blew up somewhere. */
  private void burst(Spot at) {
    if (tempest.place().filter(boss -> boss.distance(at) <= NEAR).isEmpty()) return;
    shield.shatter(scene.now());
    scene.sound(at, Sound.BLOCK_GLASS_BREAK, 0.6F);
    scene.title(LandmarksCopy.stormName(), LandmarksCopy.stormBroken());
    tempest.drain(rules.storm().sparks().share());
  }

  private void aura(Spot at) {
    if (!shield.up(scene.now())) return;
    for (var k = 0; k < 16; k++) {
      var angle = 2 * Math.PI * k / 16;
      scene
          .world()
          .spawnParticle(
              Particle.ELECTRIC_SPARK,
              at.x() + Math.cos(angle) * 1.8,
              at.y() + 0.4 + k % 4 * 0.9,
              at.z() + Math.sin(angle) * 1.8,
              1,
              0,
              0,
              0,
              0);
    }
  }

  @Override
  public boolean closed() {
    return tempest.here();
  }

  @Override
  public boolean done() {
    return tempest.slain();
  }

  @Override
  public void stop() {
    floor.stop();
    sparks.stop();
    tempest.stop();
  }

  @Override
  public Status status() {
    if (!tempest.here()) {
      return new Status(Texts.STEP_HINTS.of(rules.id()), 1, BossBar.Color.PURPLE);
    }
    return shield.up(scene.now())
        ? new Status(LandmarksCopy.stormShielded(), tempest.left(), BossBar.Color.BLUE)
        : new Status(LandmarksCopy.stormOpen(), tempest.left(), BossBar.Color.YELLOW);
  }
}
