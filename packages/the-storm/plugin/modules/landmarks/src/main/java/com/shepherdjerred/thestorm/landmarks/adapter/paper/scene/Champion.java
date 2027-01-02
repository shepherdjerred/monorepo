package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Body;
import com.shepherdjerred.thestorm.landmarks.domain.step.Ground;
import com.shepherdjerred.thestorm.landmarks.domain.step.Vitality;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/**
 * A boss: waits for somebody to step into its room, appears there, stays in it, and comes back if
 * it ever vanishes without dying.
 */
public final class Champion {
  /** From the first step into its room to the fight. */
  private static final Duration GATHERS = Duration.ofSeconds(4);

  /** It hangs this far above the floor when it appears. */
  private static final double HIGH = 1;

  /**
   * What it is.
   *
   * @param wears the block on its head, or {@code AIR}
   */
  public record Look(String name, EntityType type, Material wears, Body body) {}

  /** What the fight around it does. */
  public interface Fight {

    /** What is left of a hit on it: 1 when nothing protects it. */
    double passes();

    /** Somebody came, and it will be here in a moment. */
    void gathers();

    /** It is here. */
    void appears();
  }

  private final Ground ground;
  private final Scene scene;
  private final Look look;
  private final Fight fight;
  private final Spot middle;
  private @Nullable Instant comes;
  private @Nullable Mob mob;
  private Vitality vitality = new Vitality(1);

  public Champion(Ground ground, Scene scene, Look look, Fight fight) {
    this.ground = ground;
    this.scene = scene;
    this.look = look;
    this.fight = fight;
    middle = scene.spots().one(ground.centre());
  }

  /** Whether somebody has come and it is on its way. */
  public boolean gathering() {
    return mob == null && comes != null;
  }

  /** Where it is while it fights. */
  public Optional<Spot> tick() {
    var boss = mob;
    if (boss == null) {
      await();
      return Optional.empty();
    }
    if (slain()) return Optional.empty();
    if (!boss.isValid()) {
      scene.tools().mobs().forget(boss);
      mob = null;
      comes = null;
      return Optional.empty();
    }
    var at = Scene.at(boss);
    if (scene.beat(20)) mind(boss, at);
    return Optional.of(at);
  }

  private void await() {
    if (comes == null) {
      if (scene.fighters().stream().noneMatch(this::inside)) return;
      comes = scene.now().plus(GATHERS);
      fight.gathers();
    } else if (!scene.now().isBefore(comes)) {
      mob = appear();
      fight.appears();
    }
  }

  private boolean inside(Player player) {
    return ground.holds(middle, Scene.at(player));
  }

  private Mob appear() {
    var difficulty = scene.tools().config().difficulty();
    var own = look.body();
    vitality =
        new Vitality(
            own.health()
                * difficulty.crowd().boss(scene.crowd())
                * difficulty.strength().health(scene.level()));
    var damage = scene.damage(own.damage());
    var body = new Body(vitality.entity(), damage, own.speed(), own.scale());
    var order = new EventMobs.Order(look.type(), body, look.name(), 0);
    var boss = scene.spawn(order, middle.plus(0, HIGH, 0), this::dress);
    scene
        .tools()
        .mobs()
        .behave(
            boss,
            new EventMob() {
              @Override
              public void hurt(EntityDamageEvent event, Player by) {
                event.setDamage(event.getDamage() * vitality.felt() * fight.passes());
              }
            });
    return boss;
  }

  private void dress(Mob fresh) {
    if (!look.wears().isAir()) fresh.getEquipment().setHelmet(new ItemStack(look.wears()));
  }

  /** Keeps it in its room and after somebody. */
  private void mind(Mob boss, Spot at) {
    if (!ground.holds(middle, at)) boss.teleport(scene.location(middle));
    if (boss.getTarget() instanceof Player player && !player.isDead()) return;
    scene.fighters().stream()
        .filter(this::inside)
        .min(Comparator.comparingDouble(player -> Scene.at(player).distance(at)))
        .ifPresent(boss::setTarget);
  }

  /** Where it is while it lives. */
  public Optional<Spot> place() {
    return mob == null || mob.isDead() ? Optional.empty() : Optional.of(Scene.at(mob));
  }

  /** What is left of its health, 0 to 1. */
  public double left() {
    return mob == null || mob.isDead() ? 0 : mob.getHealth() / vitality.entity();
  }

  /** Takes a share of its health, but never the last of it: that hit belongs to a player. */
  public void drain(double share) {
    if (mob == null || mob.isDead()) return;
    mob.setHealth(Math.max(1, mob.getHealth() - share * vitality.entity()));
  }

  /** Whether the fight has begun. */
  public boolean here() {
    return mob != null;
  }

  public boolean slain() {
    return mob != null && scene.tools().mobs().slain(mob);
  }

  public void stop() {
    if (mob != null) scene.tools().mobs().remove(mob);
  }
}
