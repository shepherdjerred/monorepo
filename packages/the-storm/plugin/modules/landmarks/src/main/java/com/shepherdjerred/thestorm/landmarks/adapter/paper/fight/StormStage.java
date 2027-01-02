package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.core.boss.AbilityClock;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.EventMob;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.EventMobs;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Body;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormShield;
import com.shepherdjerred.thestorm.landmarks.domain.step.Vitality;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.jspecify.annotations.Nullable;

/**
 * The Tempest. It waits until somebody steps into the globe. A shield takes most of the damage
 * until one of its own sparks blows up beside it.
 */
public final class StormStage implements Stage {
  /** From the first step into the globe to the fight. */
  private static final Duration GATHERS = Duration.ofSeconds(4);

  /** An explosion this near breaks the shield. */
  private static final double NEAR = 5.5;

  /** It hangs this far above the floor when it appears. */
  private static final double HIGH = 1;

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
  private @Nullable Instant appears;
  private @Nullable Mob boss;
  private AbilityClock<Attack> clock;
  private Vitality vitality = new Vitality(1);

  public StormStage(StormBoss rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
    middle = scene.spots().one(rules.ground().centre());
    var storm = rules.storm();
    shield = new StormShield(storm.shield());
    floor = new StruckFloor(storm.patterns(), rules.ground(), scene);
    gale = new Gale(storm.gale(), rules.ground(), scene);
    sparks = new Sparks(storm.sparks(), scene, this::burst);
    clock = clock();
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
    if (boss == null) {
      await();
      return;
    }
    if (done()) return;
    if (!boss.isValid()) {
      // It vanished without dying. It gathers again.
      scene.tools().mobs().forget(boss);
      boss = null;
      appears = null;
      return;
    }
    var at = Scene.at(boss);
    fire();
    floor.tick();
    gale.tick(at);
    sparks.tick();
    if (scene.beat(4)) aura(at);
    if (scene.beat(20)) mind(boss, at);
  }

  private void await() {
    var now = scene.now();
    if (appears == null) {
      var came =
          scene.fighters().stream()
              .anyMatch(player -> rules.ground().holds(middle, Scene.at(player)));
      if (came) {
        appears = now.plus(GATHERS);
        scene.title(LandmarksCopy.stormName(), LandmarksCopy.stormGathers());
      } else if (scene.beat(40)) {
        scene.hint(LandmarksCopy.stormWaiting(), NamedTextColor.YELLOW);
      }
      return;
    }
    if (scene.beat(8)) {
      scene.bolt(
          middle.plus(scene.random().nextDouble() * 8 - 4, 0, scene.random().nextDouble() * 8 - 4));
    }
    if (!now.isBefore(appears)) appear();
  }

  private void appear() {
    var difficulty = scene.tools().config().difficulty();
    var own = rules.body();
    vitality =
        new Vitality(
            own.health()
                * difficulty.crowd().boss(scene.crowd())
                * difficulty.strength().health(scene.level()));
    var body = new Body(vitality.entity(), own.damage(), own.speed(), own.scale());
    var order = new EventMobs.Order(EntityType.BREEZE, body, LandmarksCopy.stormName(), 0);
    var mobs = scene.tools().mobs();
    var mob = scene.spawn(order, middle.plus(0, HIGH, 0), fresh -> {});
    mobs.behave(
        mob,
        new EventMob() {
          @Override
          public void hurt(EntityDamageEvent event, Player by) {
            event.setDamage(event.getDamage() * vitality.felt() * shield.passes(scene.now()));
            if (shield.up(scene.now())) {
              scene.sound(Scene.at(mob), Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 1.6F);
            }
          }
        });
    boss = mob;
    clock = clock();
    scene.world().strikeLightningEffect(scene.location(middle));
    scene.title(LandmarksCopy.stormName(), LandmarksCopy.stormShieldHint());
  }

  private double left() {
    return boss == null || boss.isDead() ? 0 : boss.getHealth() / vitality.entity();
  }

  private void fire() {
    var fired = clock.fire(scene.now());
    clock = fired.clock();
    for (var attack : fired.due()) {
      switch (attack) {
        // One thing to watch at a time: no lightning while the wind decides where players stand.
        case LIGHTNING -> {
          if (gale.busy() || floor.busy()) break;
          floor.cast(left() < rules.storm().patterns().low());
          scene.hint(LandmarksCopy.stormFloorHint(), NamedTextColor.YELLOW);
        }
        case GALE -> gale.begin();
        case SPARKS -> sparks.call();
      }
    }
  }

  /** A spark blew up somewhere. */
  private void burst(Spot at) {
    if (boss == null || boss.isDead() || Scene.at(boss).distance(at) > NEAR) return;
    shield.shatter(scene.now());
    scene.sound(at, Sound.BLOCK_GLASS_BREAK, 0.6F);
    scene.title(LandmarksCopy.stormName(), LandmarksCopy.stormBroken());
    var share = rules.storm().sparks().share() * vitality.entity();
    // It never takes the last of its health: that hit belongs to a player.
    boss.setHealth(Math.max(1, boss.getHealth() - share));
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

  /** Keeps it in its room and after somebody. */
  private void mind(Mob mob, Spot at) {
    if (!rules.ground().holds(middle, at)) mob.teleport(scene.location(middle));
    if (mob.getTarget() instanceof Player player && !player.isDead()) return;
    scene.fighters().stream()
        .filter(player -> rules.ground().holds(middle, Scene.at(player)))
        .min(Comparator.comparingDouble(player -> Scene.at(player).distance(at)))
        .ifPresent(mob::setTarget);
  }

  @Override
  public boolean closed() {
    return boss != null;
  }

  @Override
  public boolean done() {
    return boss != null && scene.tools().mobs().slain(boss);
  }

  @Override
  public void stop() {
    floor.stop();
    sparks.stop();
    if (boss != null) scene.tools().mobs().remove(boss);
  }

  @Override
  public Status status() {
    if (boss == null) {
      return new Status(Texts.STEP_HINTS.of(rules.id()), 1, BossBar.Color.PURPLE);
    }
    return shield.up(scene.now())
        ? new Status(LandmarksCopy.stormShielded(), left(), BossBar.Color.BLUE)
        : new Status(LandmarksCopy.stormOpen(), left(), BossBar.Color.YELLOW);
  }
}
