package com.shepherdjerred.thestorm.landmarks.adapter.paper.boss;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Ground;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** Cold that fills the room a moment after it is announced, except near the shelters. */
final class FreezeAct implements Act {
  private static final Particle.DustOptions WARM =
      new Particle.DustOptions(Color.fromRGB(0xFFC24D), 1.6F);

  /** Frost stays on the screen of those it caught for this many ticks. */
  private static final int FROST = 100;

  private final Boss.Freeze rules;
  private final Ground ground;
  private final Scene scene;
  private final Spot middle;
  private final List<Spot> shelters;
  private @Nullable Instant comes;

  FreezeAct(Boss.Freeze rules, Ground ground, Scene scene) {
    this.rules = rules;
    this.ground = ground;
    this.scene = scene;
    middle = scene.spots().one(ground.centre());
    shelters = scene.spots().all(rules.shelter().spot());
  }

  @Override
  public void begin(Spot boss) {
    comes = scene.now().plus(rules.warning());
    scene.hint(LandmarksCopy.bossFreeze(), NamedTextColor.AQUA);
    scene.sound(middle, Sound.ENTITY_PLAYER_HURT_FREEZE, 0.5F);
  }

  @Override
  public void tick(Spot boss) {
    if (comes == null) return;
    if (scene.beat(4)) {
      shelters.forEach(at -> scene.circle(at, rules.shelter().radius(), WARM));
      var left = Duration.between(scene.now(), comes).toMillis();
      var near = 1 - Math.clamp((double) left / rules.warning().toMillis(), 0, 1);
      snow((int) (20 + 120 * near));
    }
    if (scene.now().isBefore(comes)) return;
    comes = null;
    snow(400);
    scene.sound(middle, Sound.BLOCK_GLASS_BREAK, 0.5F);
    scene.fighters().stream().filter(this::caught).forEach(this::freeze);
  }

  private void snow(int count) {
    var over = scene.location(middle.plus(0, 2, 0));
    var wide = ground.radius() / 2;
    scene.world().spawnParticle(Particle.SNOWFLAKE, over, count, wide, 1.5, wide, 0.03);
  }

  private boolean caught(Player player) {
    var at = Scene.at(player);
    return ground.holds(middle, at)
        && shelters.stream().noneMatch(warm -> warm.distance(at) <= rules.shelter().radius());
  }

  private void freeze(Player player) {
    var full = player.getAttribute(Attribute.MAX_HEALTH);
    if (full == null) throw new IllegalStateException("a player without a full health");
    player.setFreezeTicks(Math.max(player.getFreezeTicks(), FROST));
    player.damage(rules.share() * full.getValue(), DamageSource.builder(DamageType.FREEZE).build());
  }

  @Override
  public boolean busy() {
    return comes != null;
  }
}
