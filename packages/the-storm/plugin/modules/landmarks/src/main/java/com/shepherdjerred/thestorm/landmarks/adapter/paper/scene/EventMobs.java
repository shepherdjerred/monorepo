package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.landmarks.domain.Bounds;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Body;
import com.shepherdjerred.thestorm.mobs.app.PlaceLevels;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Ageable;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.Vector;
import org.jspecify.annotations.Nullable;

/**
 * Every mob that belongs to a running event. They are never written to disk, so a restart or a
 * crash leaves none behind.
 */
public final class EventMobs {
  /** On every mob of an event, for anything that looks at one later. */
  public static final NamespacedKey KEY = new NamespacedKey("thestorm", "landmark_mob");

  private final World world;
  private final PlaceLevels levels;
  private final Map<UUID, Known> known = new HashMap<>();
  private final Set<UUID> slain = new HashSet<>();

  /** Where a mob came from, and where it has to stay. */
  public record Home(Spot at, Bounds bounds) {}

  private record Known(Mob mob, Home home, EventMob special) {}

  public EventMobs(World world, PlaceLevels levels) {
    this.world = world;
    this.levels = levels;
  }

  /**
   * What to spawn.
   *
   * @param name what players read above it
   * @param level 0 for a mob whose strength is already worked out
   */
  public record Order(EntityType type, Body body, String name, int level) {}

  /** Spawns a mob. {@code dress} runs before it is in the world. */
  public Mob spawn(Order order, Home home, Consumer<Mob> dress) {
    var type = order.type().getEntityClass();
    if (type == null || !Mob.class.isAssignableFrom(type)) {
      throw new IllegalStateException(order.type() + " is not a mob");
    }
    var where = location(home.at());
    var mob =
        (Mob)
            world.spawn(
                where,
                type,
                SpawnReason.CUSTOM,
                entity -> {
                  var fresh = (Mob) entity;
                  prepare(fresh, order);
                  dress.accept(fresh);
                });
    known.put(mob.getUniqueId(), new Known(mob, home, EventMob.PLAIN));
    return mob;
  }

  private Location location(Spot at) {
    return new Location(world, at.x(), at.y(), at.z());
  }

  /** Takes every mob that got out of its site back to where it came from. */
  public void leash() {
    for (var one : known.values()) {
      if (!one.mob().isValid() || one.home().bounds().holds(Scene.at(one.mob()))) continue;
      one.mob().setFallDistance(0);
      one.mob().setVelocity(new Vector());
      one.mob().teleport(location(one.home().at()));
      one.mob().setTarget(null);
    }
  }

  private void prepare(Mob mob, Order order) {
    mob.getPersistentDataContainer().set(KEY, PersistentDataType.BYTE, (byte) 1);
    mob.setPersistent(false);
    mob.setPersistenceRequired(true);
    mob.setCanPickupItems(false);
    if (mob instanceof Ageable ageable) ageable.setAdult();
    if (mob.getEquipment() != null) {
      for (var slot : EquipmentSlot.values()) {
        if (mob.canUseEquipmentSlot(slot)) mob.getEquipment().setDropChance(slot, 0);
      }
    }
    var body = order.body();
    set(mob, Attribute.MAX_HEALTH, body.health());
    set(mob, Attribute.ATTACK_DAMAGE, body.damage());
    set(mob, Attribute.MOVEMENT_SPEED, body.speed());
    set(mob, Attribute.SCALE, body.scale());
    set(mob, Attribute.FOLLOW_RANGE, 48);
    mob.setHealth(body.health());
    levels.apply(mob, order.level());
    name(mob, order.name(), order.level());
  }

  /** Writes what players read above it, after its level. */
  public void name(LivingEntity mob, String name, int level) {
    var text = Component.text(name, NamedTextColor.WHITE);
    mob.customName(level > 0 ? levels.plate(level).append(Component.space()).append(text) : text);
    mob.setCustomNameVisible(true);
  }

  private static void set(LivingEntity mob, Attribute attribute, double value) {
    var instance = mob.getAttribute(attribute);
    if (instance != null) instance.setBaseValue(value);
  }

  /** What is special about a mob from now on. */
  public void behave(Entity mob, EventMob special) {
    known.computeIfPresent(
        mob.getUniqueId(), (_, one) -> new Known(one.mob(), one.home(), special));
  }

  /** What is special about it, or null when it is no mob of a running event. */
  public @Nullable EventMob find(Entity mob) {
    var one = known.get(mob.getUniqueId());
    return one == null ? null : one.special();
  }

  /** It was killed, not merely unloaded or removed. */
  public void died(Entity mob) {
    slain.add(mob.getUniqueId());
  }

  public boolean slain(Entity mob) {
    return slain.contains(mob.getUniqueId());
  }

  public void forget(Entity mob) {
    known.remove(mob.getUniqueId());
    slain.remove(mob.getUniqueId());
  }

  public void remove(Entity mob) {
    forget(mob);
    mob.remove();
  }
}
