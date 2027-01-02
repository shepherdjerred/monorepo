package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Troop;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Waves;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Mob;
import org.bukkit.util.Transformation;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/** Pools of sap that heal the mobs of the event until a player has stood in them. */
final class Pools {
  private static final int TICKS = 20;

  private static final class Pool {
    private final Spot at;
    private final BlockDisplay sap;

    /** Ticks somebody has stood in it. */
    private int stood;

    Pool(Spot at, BlockDisplay sap) {
      this.at = at;
      this.sap = sap;
    }
  }

  private final Waves.Pools rules;
  private final Scene scene;
  private final List<Pool> open = new ArrayList<>();

  Pools(Waves.Pools rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
  }

  /** Opens so many more, where none is open yet. */
  void open(int count) {
    var spots = new ArrayList<>(scene.spots().all(Waves.POOL));
    spots.removeIf(spot -> open.stream().anyMatch(pool -> pool.at.equals(spot)));
    Collections.shuffle(spots, java.util.Random.from(scene.random()));
    for (var spot : spots.subList(0, Math.min(count, spots.size()))) {
      open.add(new Pool(spot, sap(spot)));
      scene.sound(spot, Sound.BLOCK_HONEY_BLOCK_PLACE, 0.6F);
    }
  }

  /** Only a picture: no block of the building ever changes. */
  private BlockDisplay sap(Spot at) {
    var wide = (float) rules.radius() * 1.4F;
    return scene
        .world()
        .spawn(
            scene.location(at),
            BlockDisplay.class,
            display -> {
              display.setPersistent(false);
              display.setBlock(Material.HONEY_BLOCK.createBlockData());
              display.setTransformation(
                  new Transformation(
                      new Vector3f(-wide / 2, 0.01F, -wide / 2),
                      new AxisAngle4f(),
                      new Vector3f(wide, 0.08F, wide),
                      new AxisAngle4f()));
            });
  }

  /** The open pool nearest to a mob. */
  Optional<Spot> near(Spot who) {
    return open.stream().map(pool -> pool.at).min(Comparator.comparingDouble(who::distance));
  }

  void tick(List<Mob> mobs) {
    if (!scene.beat(2)) return;
    open.removeIf(this::closed);
    if (scene.beat(TICKS)) {
      for (var pool : open) {
        scene
            .world()
            .spawnParticle(
                Particle.FALLING_HONEY, scene.location(pool.at).add(0, 1.2, 0), 12, 0.8, 0.5, 0.8);
        for (var mob : mobs) {
          if (Scene.at(mob).distance(pool.at) <= rules.radius()) Troop.heal(mob, rules.share());
        }
      }
    }
  }

  private boolean closed(Pool pool) {
    var standing =
        scene.fighters().stream()
            .filter(player -> Scene.at(player).distance(pool.at) <= rules.radius())
            .toList();
    if (standing.isEmpty()) {
      pool.stood = Math.max(0, pool.stood - 2);
      return false;
    }
    pool.stood += 2;
    var needed = rules.close().toMillis() * TICKS / 1000;
    var percent = (int) Math.min(100, 100L * pool.stood / needed);
    standing.forEach(
        player -> scene.hint(player, LandmarksCopy.waveClosing(percent), NamedTextColor.GREEN));
    if (percent < 100) return false;
    pool.sap.remove();
    scene.sound(pool.at, Sound.BLOCK_HONEY_BLOCK_BREAK, 0.8F);
    standing.forEach(
        player -> scene.hint(player, LandmarksCopy.waveClosed(), NamedTextColor.GREEN));
    return true;
  }

  boolean any() {
    return !open.isEmpty();
  }

  void stop() {
    open.forEach(pool -> pool.sap.remove());
    open.clear();
  }
}
