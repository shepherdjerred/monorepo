package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import org.bukkit.Color;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Player;

/** How the strikes of a climb look, sound and hurt. */
interface Weather {

  Particle.DustOptions ring();

  void warns(Spot at);

  void lands(Spot at);

  void hurts(Player player, double damage);

  /** Something over a player took the strike. */
  void spares(Spot over);

  static Weather of(Climb.Kind kind, Scene scene) {
    return switch (kind) {
      case LIGHTNING -> new Lightning(scene);
      case ICE -> new Ice(scene);
    };
  }

  /** Lightning, which a rod takes. */
  record Lightning(Scene scene) implements Weather {
    private static final Particle.DustOptions RING =
        new Particle.DustOptions(Color.fromRGB(0xB98CFF), 1.3F);

    @Override
    public Particle.DustOptions ring() {
      return RING;
    }

    @Override
    public void warns(Spot at) {
      scene.sound(at, Sound.BLOCK_COPPER_BULB_TURN_ON, 1.6F);
    }

    @Override
    public void lands(Spot at) {
      scene.bolt(at);
    }

    @Override
    public void hurts(Player player, double damage) {
      scene.shock(player, damage);
    }

    @Override
    public void spares(Spot over) {
      scene
          .world()
          .spawnParticle(Particle.ELECTRIC_SPARK, scene.location(over), 20, 0.3, 0.5, 0.3, 0.1);
    }
  }

  /** Ice that breaks off a ceiling. */
  record Ice(Scene scene) implements Weather {
    private static final Particle.DustOptions RING =
        new Particle.DustOptions(Color.fromRGB(0x8FE3FF), 1.3F);

    /** How high above a floor the ice is seen to fall. */
    private static final double HIGH = 4;

    @Override
    public Particle.DustOptions ring() {
      return RING;
    }

    /** It creaks, and snow trickles from where it hangs. */
    @Override
    public void warns(Spot at) {
      scene.sound(at, Sound.BLOCK_GLASS_HIT, 0.6F);
      var over = scene.location(at.plus(0, HIGH, 0));
      scene.world().spawnParticle(Particle.SNOWFLAKE, over, 20, 0.5, 0.1, 0.5, 0.01);
    }

    @Override
    public void lands(Spot at) {
      var ice = Material.PACKED_ICE.createBlockData();
      for (var up = 0.0; up < HIGH; up += 0.5) {
        var along = scene.location(at.plus(0, up, 0));
        scene.world().spawnParticle(Particle.BLOCK, along, 5, 0.2, 0.2, 0.2, 0, ice);
      }
      scene.world().spawnParticle(Particle.BLOCK, scene.location(at), 40, 0.8, 0.2, 0.8, 0, ice);
      scene.sound(at, Sound.BLOCK_GLASS_BREAK, 0.7F);
    }

    @Override
    public void hurts(Player player, double damage) {
      player.damage(damage, DamageSource.builder(DamageType.FALLING_STALACTITE).build());
    }

    @Override
    public void spares(Spot over) {
      var ice = Material.PACKED_ICE.createBlockData();
      scene.world().spawnParticle(Particle.BLOCK, scene.location(over), 20, 0.5, 0.2, 0.5, 0, ice);
    }
  }
}
