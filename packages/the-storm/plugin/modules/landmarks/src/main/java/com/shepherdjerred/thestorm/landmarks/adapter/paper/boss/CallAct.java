package com.shepherdjerred.thestorm.landmarks.adapter.paper.boss;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Troop;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Ground;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Particle;
import org.bukkit.Sound;

/** Guards, which may keep every hit off the boss while they live. */
final class CallAct implements Act {
  private final Boss.Call rules;
  private final Scene scene;
  private final Troop troop;
  private int times;

  CallAct(Boss.Call rules, Ground ground, Scene scene) {
    this.rules = rules;
    this.scene = scene;
    var middle = scene.spots().one(ground.centre());
    troop = new Troop(rules.guards().mobs(), Troop.Range.of(at -> ground.holds(middle, at)), scene);
  }

  /** Does nothing while some of the last ones are left. */
  @Override
  public void begin(Spot boss) {
    if (troop.size() > 0) return;
    var from = scene.spots().all(rules.from());
    rules.guards().wake(times++).forEach((mob, count) -> troop.bring(mob, count, from));
    from.forEach(at -> scene.world().spawnParticle(Particle.CLOUD, scene.location(at), 12));
    scene.sound(boss, Sound.ENTITY_EVOKER_PREPARE_SUMMON, 0.7F);
    scene.hint(LandmarksCopy.bossCall(), NamedTextColor.RED);
  }

  @Override
  public void tick(Spot boss) {
    troop.tick();
    if (shields() && scene.beat(60)) {
      scene.hint(LandmarksCopy.bossShielded(), NamedTextColor.RED);
    }
  }

  @Override
  public boolean busy() {
    return false;
  }

  @Override
  public boolean shields() {
    return rules.shields() && troop.size() > 0;
  }

  @Override
  public void stop() {
    troop.stop();
  }
}
