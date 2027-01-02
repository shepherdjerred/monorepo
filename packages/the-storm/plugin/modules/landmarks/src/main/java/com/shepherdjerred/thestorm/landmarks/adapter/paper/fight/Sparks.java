package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.EventMob;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.EventMobs;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Body;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;

/** Charged creepers that run at players. Where one blows up matters. */
final class Sparks {
  private static final Body BODY = new Body(20, 0, 0.27, 0.8);
  private static final int MOST = 8;

  private final StormBoss.Sparks rules;
  private final Scene scene;
  private final Consumer<Spot> burst;
  private final List<Mob> alive = new ArrayList<>();

  /**
   * None are out yet.
   *
   * @param burst told where each one blows up
   */
  Sparks(StormBoss.Sparks rules, Scene scene, Consumer<Spot> burst) {
    this.rules = rules;
    this.scene = scene;
    this.burst = burst;
  }

  void call() {
    var crowd = scene.tools().config().difficulty().crowd();
    var spots = scene.spots().all(StormBoss.SPARK);
    var count = Math.min(MOST - alive.size(), crowd.count(rules.count(), scene.crowd()));
    for (var k = 0; k < count; k++) bring(spots.get(scene.random().nextInt(spots.size())));
    scene.hint(LandmarksCopy.stormSparkHint(), NamedTextColor.LIGHT_PURPLE);
  }

  private void bring(Spot at) {
    var order =
        new EventMobs.Order(EntityType.CREEPER, BODY, LandmarksCopy.stormSpark(), scene.level());
    var mob =
        scene.spawn(
            order,
            at,
            fresh -> {
              if (fresh instanceof Creeper creeper) creeper.setPowered(true);
            });
    alive.add(mob);
    scene.bolt(at);
    scene
        .tools()
        .mobs()
        .behave(
            mob,
            new EventMob() {
              @Override
              public void blows() {
                blow(mob);
              }
            });
  }

  private void blow(Mob mob) {
    var at = Scene.at(mob);
    scene.tools().mobs().remove(mob);
    scene.world().spawnParticle(Particle.EXPLOSION_EMITTER, scene.location(at), 1);
    scene.sound(at, Sound.ENTITY_GENERIC_EXPLODE, 1.3F);
    for (var player : scene.fighters()) {
      var far = Scene.at(player).distance(at);
      if (far > rules.blow().radius()) continue;
      // Full in the middle, half at the rim.
      var left = 1 - 0.5 * far / rules.blow().radius();
      scene.shock(player, scene.damage(rules.blow().damage()) * left);
    }
    burst.accept(at);
  }

  void tick() {
    alive.removeIf(mob -> {
      if (mob.isValid() && !mob.isDead()) return false;
      scene.tools().mobs().forget(mob);
      return true;
    });
    if (!scene.beat(20)) return;
    alive.forEach(scene::chase);
  }

  void stop() {
    alive.forEach(scene.tools().mobs()::remove);
    alive.clear();
  }
}
